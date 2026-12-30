import express from "express";
import multer from "multer";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import * as XLSX from "xlsx";
import "dotenv/config";
import { ordsRequest } from "./db.js";
import { callMcpTool, generateStatement, extractInvoiceFromFile, generateInteractiveReport } from "./orchestrator.js";
import { sendApprovalAlerts, sendPosReceiptAlert, sendPoAlert, sendInvoiceReminderAlert } from "./notify.js";
import { INDIAN_STATES, DEFAULT_STORE_CONFIG, calculateGstInvoice, getSkuTaxProfile } from "./utils/gst.js";
import { buildReceiptPdfBuffer } from "./utils/pdfReceipt.js";
import { buildPurchaseOrderPdfBuffer } from "./utils/pdfPo.js";
import {
  authenticateUser,
  recordLoginForRole,
  hasAssociateLoggedInToday,
  listUsers,
  createUser,
  deleteUser,
} from "./auth.js";
import { pollGmailForInvoices } from "./invoice_watcher.js";

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

app.use(express.json());
app.use(express.static("public"));

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
if (!process.env.JWT_SECRET) {
  console.warn("[SECURITY] JWT_SECRET is not set; using fallback dev secret.");
}

// Health check endpoint (matches render.yaml healthCheckPath: /health)
app.get("/health", (_req, res) => {
  res.json({ status: "ok", uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() });
});

function requireManager(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Login required" });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== "manager") return res.status(403).json({ error: "Manager access required" });
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: "Session expired" });
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function summarizeActions(actions = [], changes = []) {
  const lines = [];
  for (const a of actions) {
    if (a.type === "CREATE_SKU") {
      lines.push(`CREATE ${a.sku}: ${a.name || a.category || "New Item"} (qty ${a.qty ?? 0}, reorder ${a.reorder_level ?? 10}, ₹${a.unit_price ?? 0})`);
    } else if (a.type === "UPDATE_SKU") {
      const updates = [];
      if (a.name !== undefined && a.name !== "") updates.push(`name="${a.name}"`);
      if (a.category !== undefined && a.category !== "") updates.push(`category="${a.category}"`);
      if (a.qty !== undefined) updates.push(`qty=${a.qty}`);
      if (a.reorder_level !== undefined) updates.push(`reorder=${a.reorder_level}`);
      if (a.unit_price !== undefined) updates.push(`price=₹${a.unit_price}`);
      lines.push(`UPDATE ${a.sku}: ${updates.length ? updates.join(", ") : "no fields"}`);
    } else if (a.type === "DELETE_SKU") {
      lines.push(`DELETE ${a.sku}`);
    } else if (a.type === "DELTA_STOCK") {
      lines.push(`STOCK ${a.sku}: ${Number(a.delta) > 0 ? "+" : ""}${a.delta} units`);
    }
  }
  if (!lines.length && changes.length) {
    for (const c of changes) {
      lines.push(`${c.sku}: ${Number(c.delta) > 0 ? "+" : ""}${c.delta} units${c.exists === false ? " (NEW SKU)" : ""}`);
    }
  }
  return lines.join("\n");
}

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

const NOTIFICATIONS_FILE = path.resolve(process.cwd(), "data", "notifications.json");
const POS_FILE = path.resolve(process.cwd(), "data", "purchase_orders.json");
const APPROVAL_NOTES_FILE = path.resolve(process.cwd(), "data", "approval_notes.json");

function pushNotification({ targetRole = "all", targetEmail = null, type = "INFO", title, message, linkTab = "hub" }) {
  const list = readJsonFile(NOTIFICATIONS_FILE, []);
  const entry = {
    id: `NTF-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    targetRole,
    targetEmail,
    type,
    title,
    message,
    linkTab,
    isRead: false,
    createdAt: new Date().toISOString(),
  };
  list.unshift(entry);
  writeJsonFile(NOTIFICATIONS_FILE, list.slice(0, 120));
  return entry;
}

function getApprovalNotes() {
  return readJsonFile(APPROVAL_NOTES_FILE, {});
}

function setApprovalNote(token, note) {
  const map = getApprovalNotes();
  map[token] = { ...(map[token] || {}), ...note };
  writeJsonFile(APPROVAL_NOTES_FILE, map);
}

async function queueApprovalRequest({ requestedBy, title, actions = [], changes = [], amount = 0, invoice = null, markInvoicePaid = null, poNo = null }) {
  const token = `tok_${crypto.randomBytes(6).toString("hex")}`;
  const payload = { actions, changes, invoice, markInvoicePaid, poNo };
  const targetServer = markInvoicePaid
    ? "mcp/invoices.js"
    : poNo
      ? "purchase-orders"
      : invoice
        ? "mcp/invoices.js + mcp/inventory.js"
        : "mcp/inventory.js";
  const targetTool = markInvoicePaid
    ? "mark_invoice_paid"
    : poNo
      ? "approve_purchase_order"
      : actions.length
        ? "bulk_crud"
        : invoice
          ? "post_invoice_and_stock"
          : "apply_stock_delta";

  const created = await callMcpTool("mcp/approvals.js", "create_approval", {
    token,
    requested_by: requestedBy || "Store User",
    title,
    target_server: targetServer,
    target_tool: targetTool,
    payload_json: JSON.stringify(payload),
    amount: Number(amount || 0),
  });

  const summary = markInvoicePaid
    ? `Mark Invoice ${markInvoicePaid.invoiceNo} (${markInvoicePaid.vendor}) as PAID`
    : poNo
      ? `Approve Purchase Order ${poNo}`
      : summarizeActions(actions, changes) || title;

  const notifyResults = await sendApprovalAlerts({
    id: created?.id ? `APR-${created.id}` : token,
    token,
    title,
    summary,
    amount: Number(amount || 0),
  });

  pushNotification({
    targetRole: "manager",
    type: "APPROVAL_PENDING",
    title: `New Approval: ${created?.id ? `APR-${created.id}` : title}`,
    message: `${requestedBy || "Store User"} submitted "${title}" (₹${Number(amount || 0).toLocaleString("en-IN")})`,
    linkTab: "approvals",
  });

  return { created, token, notifyResults, summary };
}

// --- Auth & User Management (Oracle sf_users + bcrypt + Demo Fallback) ---
app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body ?? {};
    const user = await authenticateUser(email, password);
    if (!user) return res.status(401).json({ error: "Invalid email or password" });
    recordLoginForRole(user.role);
    const token = jwt.sign(
      { id: user.id, name: user.name, role: user.role, email: user.email, authProvider: user.authProvider },
      JWT_SECRET,
      { expiresIn: "12h" }
    );
    res.json({ token, user });
  } catch (err) {
    console.error("[LOGIN] Error:", err);
    res.status(500).json({ error: "Login failed: " + err.message });
  }
});

app.get("/api/me", (req, res) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "No token" });
  try {
    const user = jwt.verify(token, JWT_SECRET);
    res.json({ user, associateLoggedInToday: hasAssociateLoggedInToday() });
  } catch {
    res.status(401).json({ error: "Session expired" });
  }
});

app.get("/api/users", requireManager, async (_req, res) => {
  try {
    const items = await listUsers();
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/users", requireManager, async (req, res) => {
  try {
    const user = await createUser(req.body ?? {});
    res.status(201).json({ user });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/users/:id", requireManager, async (req, res) => {
  try {
    await deleteUser(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/invoices/poll-gmail", requireManager, async (_req, res) => {
  const result = await pollGmailForInvoices(queueApprovalRequest);
  res.json(result);
});

// --- POS Sales Persistence (gracefully stored in data/pos_sales.json until sf_sales DDL is applied) ---
const POS_SALES_FILE = path.resolve(process.cwd(), "data", "pos_sales.json");

function loadPosSales() {
  try {
    if (!fs.existsSync(POS_SALES_FILE)) return [];
    const arr = JSON.parse(fs.readFileSync(POS_SALES_FILE, "utf8"));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function savePosSales(sales) {
  fs.mkdirSync(path.dirname(POS_SALES_FILE), { recursive: true });
  fs.writeFileSync(POS_SALES_FILE, JSON.stringify(sales.slice(0, 200), null, 2), "utf8");
}

function generatePosInvoiceNo() {
  const datePart = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).replaceAll("-", "");
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `POS-${datePart}-${rand}`;
}

// --- POS Billing Endpoints (Indian State-Wise GST + Stock Deduction + PDF Receipt + Slack) ---
app.get("/api/pos/config", (_req, res) => {
  res.json({
    store: DEFAULT_STORE_CONFIG,
    states: INDIAN_STATES,
  });
});

app.get("/api/inventory/enriched", async (_req, res) => {
  try {
    const items = await callMcpTool("mcp/inventory.js", "get_stock_levels");
    const enriched = (Array.isArray(items) ? items : []).map((it) => {
      const tax = getSkuTaxProfile(it);
      return { ...it, hsn: it.hsn_code || tax.hsn, gstRate: it.gst_rate ?? tax.gstRate };
    });
    res.json({ items: enriched });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/pos/sales", (_req, res) => {
  res.json({ items: loadPosSales() });
});

app.get("/api/pos/sales/:invoiceNo", (req, res) => {
  const sale = loadPosSales().find((s) => s.invoiceNo === req.params.invoiceNo);
  if (!sale) return res.status(404).json({ error: "Receipt not found" });
  res.json({ sale });
});

app.get("/api/pos/sales/:invoiceNo/pdf", async (req, res) => {
  try {
    const sale = loadPosSales().find((s) => s.invoiceNo === req.params.invoiceNo);
    if (!sale) return res.status(404).send("Receipt not found");
    const pdfBuffer = await buildReceiptPdfBuffer(sale);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${sale.invoiceNo}_receipt.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    console.error("[POS_PDF]", err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/pos/checkout", async (req, res) => {
  try {
    const {
      items = [],
      placeOfSupply = DEFAULT_STORE_CONFIG.storeState,
      billDiscountPct = 0,
      customerName = "Walk-in Customer",
      customerPhone = "",
      customerGstin = "",
      paymentMethod = "CASH",
      cashTendered = null,
      paymentMeta = {},
      cashier = "Store Associate",
    } = req.body ?? {};

    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: "Cart is empty. Scan or add at least one item." });
    }

    const method = String(paymentMethod || "CASH").trim().toUpperCase();
    if (!["CASH", "CARD", "UPI"].includes(method)) {
      return res.status(400).json({ error: "Payment method must be CASH, CARD, or UPI." });
    }

    // 1. Validate against live Oracle inventory before deducting anything
    const liveInventory = await callMcpTool("mcp/inventory.js", "get_stock_levels");
    const invMap = new Map(
      (Array.isArray(liveInventory) ? liveInventory : []).map((it) => [String(it.sku || "").trim().toUpperCase(), it])
    );

    const validatedLines = [];
    for (const line of items) {
      const sku = String(line.sku || "").trim().toUpperCase();
      const qty = Math.max(0, Math.floor(Number(line.qty || 0)));
      if (!sku || qty <= 0) return res.status(400).json({ error: `Invalid quantity for SKU ${sku || "unknown"}` });
      const dbItem = invMap.get(sku);
      if (!dbItem) return res.status(400).json({ error: `SKU ${sku} not found in live Oracle inventory.` });
      const available = Number(dbItem.qty || 0);
      if (qty > available) {
        return res.status(400).json({
          error: `Insufficient stock for ${sku} (${dbItem.name}). Requested ${qty}, available ${available}.`,
        });
      }
      const tax = getSkuTaxProfile(dbItem);
      validatedLines.push({
        sku,
        name: dbItem.name,
        category: dbItem.category || "Electronics",
        qty,
        unit_price: Number(dbItem.unit_price || 0),
        discountPct: Number(line.discountPct || 0),
        hsn: dbItem.hsn_code || tax.hsn,
        gstRate: dbItem.gst_rate ?? tax.gstRate,
      });
    }

    // 2. Compute authoritative Indian state-wise GST invoice on server
    const calc = calculateGstInvoice({
      items: validatedLines,
      storeState: DEFAULT_STORE_CONFIG.storeState,
      placeOfSupply,
      billDiscountPct,
    });

    if (method === "CASH" && cashTendered !== null && Number(cashTendered) < calc.grandTotal) {
      return res.status(400).json({
        error: `Cash tendered (₹${Number(cashTendered).toLocaleString("en-IN")}) is less than grand total (₹${calc.grandTotal.toLocaleString("en-IN")}).`,
      });
    }

    // 3. Deduct live stock via MCP inventory server & check reorder thresholds
    const lowStockTriggered = [];
    for (const line of calc.items) {
      const updated = await callMcpTool("mcp/inventory.js", "apply_stock_delta", {
        sku: line.sku,
        delta: -line.qty,
      });
      const qtyAfter = Number(updated?.qty ?? 0);
      const reorderLevel = Number(updated?.reorder_level ?? invMap.get(line.sku)?.reorder_level ?? 10);
      if (qtyAfter < reorderLevel) {
        lowStockTriggered.push({
          sku: line.sku,
          name: line.name,
          qtyAfter,
          reorderLevel,
        });
      }
    }

    // 4. Record dummy transaction reference & save sale receipt
    const invoiceNo = generatePosInvoiceNo();
    const txnRand = crypto.randomBytes(3).toString("hex").toUpperCase();
    const paymentRef =
      paymentMeta?.ref ||
      (method === "CASH" ? `CASH-${txnRand}` : method === "CARD" ? `CARD-AUTH-${txnRand}` : `UPI-UTR-${Date.now().toString().slice(-6)}${txnRand.slice(0, 2)}`);

    const tendered = method === "CASH" ? Number(cashTendered ?? calc.grandTotal) : calc.grandTotal;
    const changeDue = method === "CASH" ? Math.max(0, Math.round((tendered - calc.grandTotal) * 100) / 100) : 0;

    const sale = {
      invoiceNo,
      createdAt: new Date().toISOString(),
      cashier,
      customerName: String(customerName || "Walk-in Customer").trim() || "Walk-in Customer",
      customerPhone: String(customerPhone || "").trim(),
      customerGstin: String(customerGstin || "").trim().toUpperCase(),
      paymentMethod: method,
      paymentRef,
      cashTendered: tendered,
      changeDue,
      paymentMeta,
      lowStockTriggered,
      ...calc,
    };

    const allSales = loadPosSales();
    allSales.unshift(sale);
    savePosSales(allSales);

    // 5. Generate real PDF receipt buffer & notify Manager on Slack with attachment + both dashboard links
    let pdfBuffer = null;
    try {
      pdfBuffer = await buildReceiptPdfBuffer(sale);
    } catch (err) {
      console.error("[POS_PDF] Generation failed:", err.message);
    }

    const notifyResults = await sendPosReceiptAlert({ sale, pdfBuffer, lowStockTriggered });

    pushNotification({
      targetRole: "manager",
      type: "POS_SALE",
      title: `POS Sale ${sale.invoiceNo} — ₹${calc.grandTotal.toLocaleString("en-IN")}`,
      message: `${sale.customerName} (${method}) · ${calc.items.length} line item(s) · ${calc.placeOfSupply}`,
      linkTab: "pos",
    });
    if (lowStockTriggered.length) {
      pushNotification({
        targetRole: "manager",
        type: "LOW_STOCK",
        title: `Low Stock After ${sale.invoiceNo}`,
        message: lowStockTriggered.map((x) => `${x.sku} (${x.qtyAfter} left)`).join(", "),
        linkTab: "inventory",
      });
    }

    res.status(201).json({
      sale,
      lowStockTriggered,
      notifyResults,
      receiptPdfUrl: `/api/pos/sales/${encodeURIComponent(invoiceNo)}/pdf`,
    });
  } catch (err) {
    console.error("[POS_CHECKOUT]", err);
    res.status(500).json({ error: err.message || "Checkout failed." });
  }
});

// --- Manager Interactive AI Report Builder (Read-Only SELECT -> Report + PDF) ---
app.post("/api/reports/generate", requireManager, async (req, res) => {
  try {
    const { idea } = req.body ?? {};
    if (!idea || !String(idea).trim()) {
      return res.status(400).json({ error: "Please enter a report idea or question." });
    }
    let users = [];
    try {
      users = await listUsers();
    } catch (err) {
      console.warn("[REPORT] Could not fetch sf_users:", err.message);
    }
    const report = await generateInteractiveReport(String(idea).trim(), {
      users,
      requestedBy: req.user?.name || req.user?.email || "Manager",
    });
    res.json(report);
  } catch (err) {
    console.error("[REPORT] Generation failed:", err);
    res.status(500).json({ error: err.message || "Could not generate report." });
  }
});

// --- Command Hub AI Agent (Multi-Turn Memory + Query + Mandatory-Field CRUD) ---
app.post("/api/statement", async (req, res) => {
  try {
    const { question, history = [], requestedBy = "Store User" } = req.body ?? {};
    const plan = await generateStatement(question, { history });

    if (plan.mode === "ACTION" && plan.actions.length > 0) {
      const queued = await queueApprovalRequest({
        requestedBy,
        title: plan.title || question,
        actions: plan.actions,
        amount: plan.amount || 0,
      });
      return res.json({
        ...plan,
        queued,
        statement: `${plan.statement}\n\nQueued for Manager Approval as **APR-${queued.created?.id ?? queued.token}** (Email: ${queued.notifyResults.email}, Slack: ${queued.notifyResults.slack}, WhatsApp: ${queued.notifyResults.whatsapp}).`,
      });
    }

    res.json(plan);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// --- Inventory & Excel Bulk Upload ---
app.get("/api/inventory", async (_req, res) => {
  try {
    const items = await callMcpTool("mcp/inventory.js", "get_stock_levels");
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/inventory/template", (_req, res) => {
  const rows = [
    { action: "CREATE", sku: "SKU-1100", name: "Laser Printer Pro", category: "Printer", qty: 10, reorder_level: 5, unit_price: 12999 },
    { action: "UPDATE", sku: "SKU-101", name: "Bluetooth Earbuds Pro", category: "Audio", qty: 25, reorder_level: 15, unit_price: 1499 },
    { action: "DELTA", sku: "SKU-102", name: "", category: "", qty: 10, reorder_level: "", unit_price: "" },
    { action: "DELETE", sku: "SKU-999", name: "", category: "", qty: "", reorder_level: "", unit_price: "" },
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "InventoryCRUD");
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  res.setHeader("Content-Disposition", 'attachment; filename="storeflow_inventory_template.xlsx"');
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.send(buf);
});

app.post("/api/inventory/bulk-parse", upload.single("file"), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No Excel/CSV file uploaded" });
    const wb = XLSX.read(req.file.buffer, { type: "buffer" });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: "" });

    const actions = [];
    const warnings = [];
    for (let idx = 0; idx < rawRows.length; idx++) {
      // Normalize headers to lowercase trimmed keys so Qty/QTY/qty all match
      const r = {};
      for (const [k, v] of Object.entries(rawRows[idx])) {
        r[String(k).trim().toLowerCase()] = v;
      }
      const op = String(r.action || "").trim().toUpperCase();
      const sku = String(r.sku || "").trim().toUpperCase();
      if (!sku || !op) continue;

      const hasVal = (v) => v !== undefined && v !== null && String(v).trim() !== "";
      const toNum = (v) => {
        const n = Number(v);
        return Number.isNaN(n) ? null : n;
      };

      if (op === "CREATE") {
        const qty = hasVal(r.qty) ? toNum(r.qty) : 0;
        const reorder = hasVal(r.reorder_level) ? toNum(r.reorder_level) : 10;
        const price = hasVal(r.unit_price) ? toNum(r.unit_price) : 0;
        if (qty === null || reorder === null || price === null || qty < 0 || reorder < 0 || price < 0) {
          warnings.push(`Row ${idx + 2} (${sku}): skipped due to invalid negative/non-numeric value.`);
          continue;
        }
        actions.push({
          type: "CREATE_SKU",
          sku,
          name: String(r.name || `${r.category || "Item"} (${sku})`).trim(),
          category: String(r.category || "General").trim(),
          qty,
          reorder_level: reorder,
          unit_price: price,
        });
      } else if (op === "UPDATE") {
        const obj = { type: "UPDATE_SKU", sku };
        if (hasVal(r.name)) obj.name = String(r.name).trim();
        if (hasVal(r.category)) obj.category = String(r.category).trim();
        if (hasVal(r.qty)) {
          const n = toNum(r.qty);
          if (n === null || n < 0) { warnings.push(`Row ${idx + 2} (${sku}): invalid qty.`); continue; }
          obj.qty = n;
        }
        if (hasVal(r.reorder_level)) {
          const n = toNum(r.reorder_level);
          if (n === null || n < 0) { warnings.push(`Row ${idx + 2} (${sku}): invalid reorder_level.`); continue; }
          obj.reorder_level = n;
        }
        if (hasVal(r.unit_price)) {
          const n = toNum(r.unit_price);
          if (n === null || n < 0) { warnings.push(`Row ${idx + 2} (${sku}): invalid unit_price.`); continue; }
          obj.unit_price = n;
        }
        actions.push(obj);
      } else if (op === "DELTA") {
        const rawDelta = hasVal(r.qty) ? r.qty : hasVal(r.delta) ? r.delta : "";
        const delta = toNum(rawDelta);
        if (!hasVal(rawDelta) || delta === null || delta === 0) {
          warnings.push(`Row ${idx + 2} (${sku}): DELTA requires non-zero qty or delta.`);
          continue;
        }
        actions.push({ type: "DELTA_STOCK", sku, delta });
      } else if (op === "DELETE") {
        actions.push({ type: "DELETE_SKU", sku });
      } else {
        warnings.push(`Row ${idx + 2} (${sku}): unknown action "${op}".`);
      }
    }

    if (!actions.length) {
      return res.status(400).json({
        error: "No valid rows found. Use action: CREATE, UPDATE, DELTA, or DELETE with a sku column.",
        warnings,
      });
    }
    res.json({ actions, warnings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Smart Reorder Forecasting & Burn-Rate Insights (#10) ---
app.get("/api/insights/forecast", async (_req, res) => {
  try {
    const rawInv = await callMcpTool("mcp/inventory.js", "get_stock_levels");
    const inventory = Array.isArray(rawInv) ? rawInv : [];
    const sales = loadPosSales();

    // Aggregate sold units per SKU across recorded POS sales
    const soldMap = new Map();
    const dates = sales.map((s) => new Date(s.createdAt).getTime()).filter((t) => !Number.isNaN(t));
    const spanDays = dates.length >= 2 ? Math.max(1, Math.round((Math.max(...dates) - Math.min(...dates)) / 86400000)) : 7;

    for (const s of sales) {
      for (const it of s.items || []) {
        const sku = String(it.sku || "").toUpperCase();
        soldMap.set(sku, (soldMap.get(sku) || 0) + Number(it.qty || 0));
      }
    }

    const items = inventory.map((it) => {
      const sku = String(it.sku || "").toUpperCase();
      const qty = Number(it.qty || 0);
      const reorder = Math.max(1, Number(it.reorder_level || 10));
      const soldRecent = soldMap.get(sku) || 0;
      const measuredDaily = soldRecent > 0 ? soldRecent / spanDays : 0;
      // Fallback heuristic if no POS sales yet for this SKU: assume reorder_level covers ~10 days
      const dailyVelocity = measuredDaily > 0 ? Number(measuredDaily.toFixed(2)) : Number((reorder / 10).toFixed(2));
      const daysLeft = dailyVelocity > 0 ? Math.round((qty / dailyVelocity) * 10) / 10 : 999;
      const targetQty = Math.max(reorder * 2, Math.ceil(dailyVelocity * 14));
      const recommendedPoQty = qty < reorder || daysLeft <= 7 ? Math.max(5, targetQty - qty) : 0;
      const urgency =
        qty === 0 || daysLeft <= 3 ? "CRITICAL" : qty < reorder || daysLeft <= 10 ? "SOON" : "HEALTHY";

      return {
        sku,
        name: it.name,
        category: it.category || "Electronics",
        qty,
        reorderLevel: reorder,
        unitPrice: Number(it.unit_price || 0),
        soldRecent,
        dailyVelocity,
        source: measuredDaily > 0 ? "pos_sales" : "baseline",
        daysLeft,
        recommendedPoQty,
        urgency,
      };
    });

    items.sort((a, b) => a.daysLeft - b.daysLeft);
    res.json({
      spanDays,
      salesAnalyzed: sales.length,
      items,
      urgentCount: items.filter((i) => i.urgency !== "HEALTHY").length,
    });
  } catch (err) {
    console.error("[FORECAST]", err);
    res.status(500).json({ error: err.message });
  }
});

// --- Notifications Center (#8) ---
app.get("/api/notifications", (req, res) => {
  const role = String(req.query.role || "all").toLowerCase();
  const list = readJsonFile(NOTIFICATIONS_FILE, []).filter((n) => {
    if (role === "manager") return true;
    return n.targetRole === "all" || n.targetRole === role;
  });
  res.json({ items: list, unreadCount: list.filter((n) => !n.isRead).length });
});

app.post("/api/notifications/read-all", (_req, res) => {
  const list = readJsonFile(NOTIFICATIONS_FILE, []).map((n) => ({ ...n, isRead: true }));
  writeJsonFile(NOTIFICATIONS_FILE, list);
  res.json({ ok: true });
});

// --- Invoices & Payments Tab (#3) ---
app.get("/api/invoices", async (_req, res) => {
  try {
    const items = await callMcpTool("mcp/invoices.js", "get_invoice_summary");
    res.json({ items: Array.isArray(items) ? items : [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/invoices/:id/mark-paid", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { invoiceNo, vendor, amount, requestedBy = "Manager", paymentRef = "" } = req.body ?? {};
    if (!id) return res.status(400).json({ error: "Valid invoice id required" });
    const queued = await queueApprovalRequest({
      requestedBy,
      title: `Mark Invoice ${invoiceNo || `#${id}`} Paid (${vendor || "Vendor"})`,
      amount: Number(amount || 0),
      markInvoicePaid: { id, invoiceNo: invoiceNo || `#${id}`, vendor: vendor || "Vendor", paymentRef },
    });
    res.json(queued);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/invoices/remind", async (_req, res) => {
  try {
    const items = await callMcpTool("mcp/invoices.js", "get_invoice_summary");
    const unpaid = (Array.isArray(items) ? items : []).filter((i) => String(i.status || "").toUpperCase() !== "PAID");
    if (!unpaid.length) return res.json({ message: "All invoices are already PAID!", count: 0 });
    const result = await sendInvoiceReminderAlert({ invoices: unpaid });
    res.json({ count: unpaid.length, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Auto-Reorder Purchase Orders (#1) ---
app.get("/api/purchase-orders", (_req, res) => {
  res.json({ items: readJsonFile(POS_FILE, []) });
});

app.get("/api/purchase-orders/:poNo/pdf", async (req, res) => {
  try {
    const po = readJsonFile(POS_FILE, []).find((p) => p.poNo === req.params.poNo);
    if (!po) return res.status(404).send("Purchase order not found");
    const pdfBuffer = await buildPurchaseOrderPdfBuffer(po);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${po.poNo}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/purchase-orders", async (req, res) => {
  try {
    const {
      vendor = "Preferred Electronics Distributor",
      vendorEmail = "",
      notes = "",
      items = [],
      createdBy = "Store Manager",
    } = req.body ?? {};

    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: "Select at least one SKU to include in the PO." });
    }

    const cleanItems = items
      .map((i) => ({
        sku: String(i.sku || "").trim().toUpperCase(),
        name: String(i.name || i.sku || "").trim(),
        qty: Math.max(1, Math.floor(Number(i.qty || 1))),
        unitCost: Math.max(0, Number(i.unitCost ?? i.unit_price ?? 0)),
      }))
      .filter((i) => i.sku);

    const totalAmount = cleanItems.reduce((s, i) => s + i.qty * i.unitCost, 0);
    const datePart = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).replaceAll("-", "");
    const poNo = `PO-${datePart}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

    const po = {
      poNo,
      vendor: String(vendor).trim() || "Preferred Electronics Distributor",
      vendorEmail: String(vendorEmail).trim(),
      notes: String(notes).trim(),
      items: cleanItems,
      totalAmount: Math.round(totalAmount * 100) / 100,
      status: "PENDING",
      createdBy,
      createdAt: new Date().toISOString(),
    };

    const list = readJsonFile(POS_FILE, []);
    list.unshift(po);
    writeJsonFile(POS_FILE, list.slice(0, 150));

    const queued = await queueApprovalRequest({
      requestedBy: createdBy,
      title: `Purchase Order ${poNo} (${po.vendor}, ${cleanItems.length} SKU${cleanItems.length === 1 ? "" : "s"})`,
      amount: po.totalAmount,
      poNo,
    });

    let pdfBuffer = null;
    try { pdfBuffer = await buildPurchaseOrderPdfBuffer(po); } catch {}
    const slackRes = await sendPoAlert({ po, pdfBuffer });

    res.status(201).json({
      po,
      queued,
      slackRes,
      pdfUrl: `/api/purchase-orders/${encodeURIComponent(poNo)}/pdf`,
    });
  } catch (err) {
    console.error("[PO_CREATE]", err);
    res.status(500).json({ error: err.message });
  }
});

// --- Requests & Invoice Upload ---
app.get("/api/requests", async (req, res) => {
  try {
    const items = await callMcpTool("mcp/approvals.js", "list_requests");
    const notes = getApprovalNotes();
    let enriched = (Array.isArray(items) ? items : []).map((r) => ({
      ...r,
      rejection_reason: notes[r.token]?.rejectionReason || "",
      decided_by: notes[r.token]?.decidedBy || "",
    }));
    if (String(req.query.mine || "") === "true" && req.query.by) {
      const target = String(req.query.by).trim().toLowerCase();
      enriched = enriched.filter((r) => String(r.requested_by || "").trim().toLowerCase() === target);
    }
    res.json({ items: enriched });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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

app.post("/api/requests", async (req, res) => {
  try {
    const { requestedBy = "Store Associate", title, actions = [], changes = [], amount = 0, invoice = null } = req.body ?? {};
    const queued = await queueApprovalRequest({ requestedBy, title, actions, changes, amount, invoice });
    res.json(queued);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// --- Slack File Upload Auto-Ingest (Invoice PDF / Image -> Manager Approval) ---
const processedSlackFiles = new Set();

app.post("/api/webhooks/slack", async (req, res) => {
  // 1. Slack URL verification handshake
  if (req.body?.type === "url_verification") {
    console.log("[SLACK_WATCHER] URL verification challenge received");
    return res.status(200).send(req.body.challenge);
  }

  // Skip duplicate Slack retries
  if (req.headers["x-slack-retry-num"]) {
    console.log("[SLACK_WATCHER] Skipping retry:", req.headers["x-slack-retry-num"]);
    return res.sendStatus(200);
  }

  // Acknowledge immediately so Slack doesn't retry
  res.sendStatus(200);

  const event = req.body?.event;
  console.log("[SLACK_WATCHER] event:", event?.type, "file_id:", event?.file_id);
  if (event?.type !== "file_shared" || !event.file_id) return;

  if (!process.env.SLACK_BOT_TOKEN) {
    console.warn("[SLACK_WATCHER] SLACK_BOT_TOKEN not set");
    return;
  }
  if (processedSlackFiles.has(event.file_id)) {
    console.log("[SLACK_WATCHER] Already processed:", event.file_id);
    return;
  }
  processedSlackFiles.add(event.file_id);

  try {
    // 2. Fetch file metadata
    const infoRes = await fetch(`https://slack.com/api/files.info?file=${encodeURIComponent(event.file_id)}`, {
      headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
    });
    const info = await infoRes.json();
    if (!info.ok || !info.file) {
      console.error("[SLACK_WATCHER] files.info error:", info.error);
      processedSlackFiles.delete(event.file_id);
      return;
    }

    const file = info.file;
    console.log("[SLACK_WATCHER] file:", file.name, "mime:", file.mimetype);

    // Only process PDFs & images
    if (!/^(application\/pdf|image\/(png|jpeg|jpg))$/i.test(file.mimetype || "")) {
      console.log("[SLACK_WATCHER] Skipping unsupported mime:", file.mimetype);
      return;
    }

    // 3. Download file from Slack
    const fileRes = await fetch(file.url_private_download || file.url_private, {
      headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
    });
    if (!fileRes.ok) throw new Error(`Slack file download failed: ${fileRes.status}`);
    const buffer = Buffer.from(await fileRes.arrayBuffer());

    // 4. Parse with Gemini Vision & queue approval + Slack alert
    const ext = await extractInvoiceFromFile(buffer, file.mimetype);
    await queueApprovalRequest({
      requestedBy: "Slack File Upload",
      title: `Slack Invoice ${ext.invoiceNo || file.name} (${ext.vendor || "Vendor"})`,
      changes: (ext.items || []).map((i) => ({
        sku: i.sku,
        delta: i.qtyDelta,
        name: i.name,
        category: i.category,
        unitCost: i.unitCost,
        exists: i.exists,
      })),
      amount: ext.total || 0,
      invoice: ext,
    });
    console.log("[SLACK_WATCHER] Queued invoice:", ext.invoiceNo || file.name);
  } catch (err) {
    processedSlackFiles.delete(event.file_id);
    console.error("[SLACK_WATCHER] Error:", err.message);
  }
});

// --- Execute Approved Request against Oracle AI DB ---
async function handleDecision(token, decision, { reason = "", decidedBy = "Manager" } = {}) {
  const list = await ordsRequest("/sf_approval_requests/?limit=1000");
  const row = (list.items ?? []).find((r) => r.token === token);
  if (!row) return { status: 404, message: "Approval request not found." };
  if (String(row.status || "").toUpperCase() !== "PENDING") {
    return { status: 400, message: `Already marked ${row.status}.` };
  }

  const payload = JSON.parse(row.payload_json || "{}");

  if (decision === "APPROVED") {
    for (const act of payload.actions ?? []) {
      if (act.type === "CREATE_SKU") {
        await callMcpTool("mcp/inventory.js", "create_sku", {
          sku: act.sku,
          name: act.name,
          category: act.category,
          qty: Number(act.qty ?? 0),
          reorder_level: Number(act.reorder_level ?? 10),
          unit_price: Number(act.unit_price ?? 0),
        });
      } else if (act.type === "UPDATE_SKU") {
        await callMcpTool("mcp/inventory.js", "update_sku", act);
      } else if (act.type === "DELETE_SKU") {
        await callMcpTool("mcp/inventory.js", "delete_sku", { sku: act.sku });
      } else if (act.type === "DELTA_STOCK") {
        await callMcpTool("mcp/inventory.js", "apply_stock_delta", {
          sku: act.sku,
          delta: Number(act.delta ?? 0),
          name: act.name,
          category: act.category,
          unit_price: act.unit_price !== undefined ? Number(act.unit_price) : undefined,
        });
      }
    }

    for (const ch of payload.changes ?? []) {
      await callMcpTool("mcp/inventory.js", "apply_stock_delta", {
        sku: ch.sku,
        delta: Number(ch.delta),
        name: ch.name,
        category: ch.category,
        unit_price: ch.unitCost !== undefined ? Number(ch.unitCost) : undefined,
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

    if (payload.markInvoicePaid?.id) {
      await callMcpTool("mcp/invoices.js", "mark_invoice_paid", {
        id: Number(payload.markInvoicePaid.id),
        payment_ref: payload.markInvoicePaid.paymentRef || "",
      });
    }
  }

  // Update PO status if linked
  if (payload.poNo) {
    const pos = readJsonFile(POS_FILE, []);
    const idx = pos.findIndex((p) => p.poNo === payload.poNo);
    if (idx !== -1) {
      pos[idx].status = decision;
      pos[idx].decidedBy = decidedBy;
      pos[idx].decidedAt = new Date().toISOString();
      if (reason) pos[idx].rejectionReason = reason;
      writeJsonFile(POS_FILE, pos);
    }
  }

  setApprovalNote(token, {
    rejectionReason: decision === "REJECTED" ? String(reason || "").trim() : "",
    decidedBy,
    decidedAt: new Date().toISOString(),
  });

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
      created_at: row.created_at ?? null,
      decided_at: new Date().toISOString(),
    },
  });

  pushNotification({
    targetRole: "all",
    type: decision === "APPROVED" ? "APPROVED" : "REJECTED",
    title: `APR-${row.id} ${decision}`,
    message: `${row.title}${decision === "REJECTED" && reason ? ` — Reason: ${reason}` : ""}`,
    linkTab: "tracker",
  });

  return { status: 200, message: `Request APR-${row.id} ${decision}. Oracle AI DB updated.` };
}

// --- Safe confirmation page for Email / Slack / WhatsApp links ---
app.get("/review/:token", async (req, res) => {
  try {
    const token = req.params.token;
    const list = await ordsRequest("/sf_approval_requests/?limit=1000");
    const row = (list.items ?? []).find((r) => r.token === token);
    if (!row) {
      return res.status(404).send(`<h2>StoreFlow AI</h2><p>Approval request not found.</p><a href="/">Back to Dashboard</a>`);
    }

    const payload = JSON.parse(row.payload_json || "{}");
    const details = summarizeActions(payload.actions, payload.changes)
      .split("\n")
      .filter(Boolean)
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join("");
    const isPending = String(row.status || "").toUpperCase() === "PENDING";
    const safeToken = escapeHtml(token);

    res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>StoreFlow AI — Review APR-${escapeHtml(row.id)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 16px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 28px; max-width: 460px; width: 100%; box-shadow: 0 6px 24px rgba(15,23,42,.08); }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: ${isPending ? "#fef3c7" : "#e2e8f0"}; color: ${isPending ? "#92400e" : "#334155"}; }
    h2 { margin: 12px 0 6px; color: #0f172a; font-size: 20px; }
    p { color: #475569; font-size: 14px; margin: 4px 0; }
    ul { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 16px 12px 30px; margin: 16px 0; font-size: 13px; color: #0f172a; }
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
    ${details ? `<ul>${details}</ul>` : ""}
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

for (const action of ["approve", "reject"]) {
  const decision = action === "approve" ? "APPROVED" : "REJECTED";
  app.get(`/api/approvals/:token/${action}`, (req, res) => {
    res.redirect(`/review/${encodeURIComponent(req.params.token)}`);
  });
  app.post(`/api/approvals/:token/${action}`, async (req, res) => {
    try {
      const { reason = "", decidedBy = "Manager" } = req.body ?? {};
      const out = await handleDecision(req.params.token, decision, { reason, decidedBy });
      res.status(out.status).json(out);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: err.message });
    }
  });
}

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0", () => console.log(`✅ StoreFlow MCP Hub running at http://localhost:${port}`));

if (process.env.ENABLE_GMAIL_WATCHER === "true") {
  setInterval(() => pollGmailForInvoices(queueApprovalRequest), 5 * 60 * 1000);
}