import express from "express";
import multer from "multer";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import "dotenv/config";
import { ordsRequest } from "./db.js";
import { callMcpTool, generateStatement, extractInvoiceFromFile } from "./orchestrator.js";
import { sendApprovalAlerts } from "./notify.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";

// Simple role login (demo accounts work immediately even before seeding sf_users)
const DEMO_USERS = [
  { id: 1, email: "manager@store.com", password: "manager123", name: "Sudipta (Manager)", role: "manager" },
  { id: 2, email: "associate@store.com", password: "associate123", name: "Store Associate", role: "associate" },
];

app.post("/api/login", (req, res) => {
  const { email, password } = req.body ?? {};
  const user = DEMO_USERS.find((u) => u.email === email && u.password === password);
  if (!user) return res.status(401).json({ error: "Invalid email or password" });
  const token = jwt.sign({ id: user.id, name: user.name, role: user.role }, JWT_SECRET, { expiresIn: "12h" });
  res.json({ token, user: { id: user.id, name: user.name, role: user.role } });
});

// Unified AI Statement across all 3 MCP servers
app.post("/api/statement", async (req, res) => {
  try {
    const data = await generateStatement(req.body?.question);
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Live Inventory from MCP
app.get("/api/inventory", async (_req, res) => {
  try {
    const items = await callMcpTool("mcp/inventory.js", "get_stock_levels");
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Live Requests / Tracker Queue from MCP
app.get("/api/requests", async (_req, res) => {
  try {
    const items = await callMcpTool("mcp/approvals.js", "list_requests");
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload Invoice PDF / Image -> Gemini Vision + Live SKU check
app.post("/api/upload-invoice", upload.single("invoice"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    const extracted = await extractInvoiceFromFile(req.file.buffer, req.file.mimetype);
    res.json(extracted);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Submit Create/Update Request -> Queue Approval + Fire Email/Slack/WhatsApp Alerts
app.post("/api/requests", async (req, res) => {
  try {
    const { requestedBy = "Store Associate", title, changes = [], amount = 0, invoice = null } = req.body ?? {};
    const token = `tok_${crypto.randomBytes(6).toString("hex")}`;
    const payload = { changes, invoice };

    const created = await callMcpTool("mcp/approvals.js", "create_approval", {
      token,
      requested_by: requestedBy,
      title,
      target_server: invoice ? "mcp/invoices.js + mcp/inventory.js" : "mcp/inventory.js",
      target_tool: invoice ? "post_invoice_and_stock" : "apply_stock_delta",
      payload_json: JSON.stringify(payload),
      amount: Number(amount || 0),
    });

    const summaryLines = changes.map((c) => `${c.sku}: ${c.delta > 0 ? "+" : ""}${c.delta} units`).join("\n");
    const notifyResults = await sendApprovalAlerts({
      id: created?.id ? `APR-${created.id}` : token,
      token,
      title,
      summary: summaryLines || title,
      amount: Number(amount || 0),
    });

    res.json({ created, token, notifyResults });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Helper to escape HTML in confirmation page
function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Helper to approve/reject from UI or confirmation page (POST only)
async function handleDecision(token, decision) {
  const list = await ordsRequest("/sf_approval_requests/?limit=1000");
  const row = (list.items ?? []).find((r) => r.token === token);
  if (!row) return { status: 404, message: "Approval request not found." };
  if (row.status !== "PENDING") return { status: 400, message: `Already marked ${row.status}.` };

  if (decision === "APPROVED") {
    const payload = JSON.parse(row.payload_json || "{}");
    for (const ch of payload.changes ?? []) {
      await callMcpTool("mcp/inventory.js", "apply_stock_delta", {
        sku: ch.sku,
        delta: Number(ch.delta),
      });
    }
    if (payload.invoice?.invoiceNo) {
      await callMcpTool("mcp/invoices.js", "post_invoice", {
        invoice_no: payload.invoice.invoiceNo,
        vendor: payload.invoice.vendor || "Vendor",
        total_amount: Number(payload.invoice.total || row.amount || 0),
        status: "PENDING",
        due_date: payload.invoice.dueDate,
      });
    }
  }

  await ordsRequest(`/sf_approval_requests/${row.id}`, {
    method: "PUT",
    body: {
      id: row.id,
      token: row.token,
      requested_by: row.requested_by,
      title: row.title,
      target_server: row.target_server,
      target_tool: row.target_tool,
      payload_json: row.payload_json,
      amount: row.amount,
      status: decision,
      stage: "COMPLETED",
    },
  });

  return { status: 200, message: `Request APR-${row.id} ${decision}. Oracle AI DB updated.` };
}

// Safe confirmation page for Email / Slack / WhatsApp links (prevents bot auto-reject on GET)
app.get("/review/:token", async (req, res) => {
  try {
    const token = req.params.token;
    const list = await ordsRequest("/sf_approval_requests/");
    const row = (list.items ?? []).find((r) => r.token === token);
    if (!row) {
      return res.status(404).send(`<h2>StoreFlow AI</h2><p>Approval request not found.</p><a href="/">Back to Dashboard</a>`);
    }

    const payload = JSON.parse(row.payload_json || "{}");
    const changesHtml = (payload.changes ?? [])
      .map((c) => `<li><strong>${escapeHtml(c.sku)}</strong>: ${c.delta > 0 ? "+" : ""}${escapeHtml(c.delta)} units</li>`)
      .join("");
    const isPending = row.status === "PENDING";
    const safeToken = escapeHtml(token);

    res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>StoreFlow AI — Review APR-${escapeHtml(row.id)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 16px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 28px; max-width: 440px; width: 100%; box-shadow: 0 6px 24px rgba(15,23,42,.08); }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: ${isPending ? "#fef3c7" : "#e2e8f0"}; color: ${isPending ? "#92400e" : "#334155"}; }
    h2 { margin: 12px 0 6px; color: #0f172a; font-size: 20px; }
    p { color: #475569; font-size: 14px; margin: 4px 0; }
    ul { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 16px 12px 30px; margin: 16px 0; font-size: 14px; color: #0f172a; }
    .row { display: flex; gap: 12px; margin-top: 20px; }
    button { flex: 1; border: 0; border-radius: 10px; padding: 12px 16px; font-size: 15px; font-weight: 600; cursor: pointer; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .approve { background: #059669; color: #fff; }
    .reject { background: #dc2626; color: #fff; }
    #msg { margin-top: 16px; font-size: 14px; font-weight: 600; text-align: center; }
    .back { display: block; text-align: center; margin-top: 18px; color: #2563eb; font-size: 13px; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">APR-${escapeHtml(row.id)} · ${escapeHtml(row.status)}</span>
    <h2>${escapeHtml(row.title)}</h2>
    <p>Requested by: <strong>${escapeHtml(row.requested_by)}</strong></p>
    <p>Total Value: <strong>₹${Number(row.amount || 0).toLocaleString("en-IN")}</strong></p>
    ${changesHtml ? `<ul>${changesHtml}</ul>` : ""}
    ${isPending ? `
      <div class="row">
        <button class="approve" onclick="decide('approve')">Approve</button>
        <button class="reject" onclick="decide('reject')">Reject</button>
      </div>
    ` : `<p style="margin-top:16px;">This request is already <strong>${escapeHtml(row.status)}</strong>.</p>`}
    <div id="msg"></div>
    <a class="back" href="/">Open StoreFlow Dashboard</a>
  </div>
  <script>
    async function decide(action) {
      const msg = document.getElementById("msg");
      document.querySelectorAll("button").forEach((b) => (b.disabled = true));
      msg.style.color = "#334155";
      msg.textContent = "Updating Oracle AI DB...";
      const res = await fetch("/api/approvals/${safeToken}/" + action, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        msg.style.color = action === "approve" ? "#059669" : "#dc2626";
        msg.textContent = data.message || ("Saved: " + action.toUpperCase());
      } else {
        msg.style.color = "#dc2626";
        msg.textContent = data.message || data.error || "Could not update request.";
      }
    }
  </script>
</body>
</html>`);
  } catch (err) {
    res.status(500).send(`Error: ${escapeHtml(err.message)}`);
  }
});

// Redirect GET approve/reject links safely to confirmation page so bots cannot trigger them
for (const action of ["approve", "reject"]) {
  const decision = action === "approve" ? "APPROVED" : "REJECTED";
  app.get(`/api/approvals/:token/${action}`, (req, res) => {
    res.redirect(`/review/${encodeURIComponent(req.params.token)}`);
  });
  app.post(`/api/approvals/:token/${action}`, async (req, res) => {
    try {
      const out = await handleDecision(req.params.token, decision);
      res.status(out.status).json(out);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log(`✅ StoreFlow MCP Hub running at http://localhost:${port}`));