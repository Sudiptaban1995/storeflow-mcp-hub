import nodemailer from "nodemailer";
import "dotenv/config";

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeSlackText(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export async function sendApprovalAlerts({ id, token, title, summary, amount }) {
  const base = (process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000").replace(/\/+$/, "");
  const reviewUrl = `${base}/review/${encodeURIComponent(token)}`;
  const formattedAmount = Number(amount || 0).toLocaleString("en-IN");
  const textMsg =
    `StoreFlow AI Approval (${id})\n` +
    `${title}\n${summary}\nValue: ₹${formattedAmount}\n` +
    `Review & Decide: ${reviewUrl}`;

  const results = { email: "skipped", slack: "skipped", whatsapp: "skipped" };

  // 1. Email (Gmail App Password) with 5s timeout so Render doesn't hang
  if (process.env.ENABLE_EMAIL_ALERTS === "true" && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.MANAGER_EMAIL) {
    try {
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 5000,
      });
      await transporter.sendMail({
        from: process.env.SMTP_USER,
        to: process.env.MANAGER_EMAIL,
        subject: `[Action Required] Approve ${id}: ${title}`,
        html: `
          <h3>${escapeHtml(title)}</h3>
          <p>${escapeHtml(summary).replace(/\n/g, "<br/>")}</p>
          <p><strong>Est. Value:</strong> ₹${escapeHtml(formattedAmount)}</p>
          <p>
            <a href="${escapeHtml(reviewUrl)}" style="background:#0f172a;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block;font-weight:600;">Review &amp; Approve / Reject</a>
          </p>`,
      });
      results.email = "sent";
    } catch (e) {
      results.email = `error: ${e.message}`;
    }
  }

  // 2. Slack Webhook
  if (process.env.SLACK_WEBHOOK_URL) {
    try {
      const r = await fetch(process.env.SLACK_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: `*StoreFlow AI Approval (${escapeSlackText(id)})*\n>${escapeSlackText(title)}\n>${escapeSlackText(summary).replace(/\n/g, "\n>")}\n>Value: ₹${formattedAmount}\n<${reviewUrl}|Review & Approve / Reject>`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      results.slack = r.ok ? "sent" : `error: ${r.status}`;
    } catch (e) {
      results.slack = `error: ${e.message}`;
    }
  }

  // 3. WhatsApp (Twilio Sandbox)
  if (
    process.env.TWILIO_SID &&
    process.env.TWILIO_TOKEN &&
    process.env.TWILIO_WHATSAPP_FROM &&
    process.env.MANAGER_WHATSAPP_TO
  ) {
    try {
      const auth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString("base64");
      const form = new URLSearchParams({
        From: process.env.TWILIO_WHATSAPP_FROM,
        To: process.env.MANAGER_WHATSAPP_TO,
        Body: textMsg,
      });
      const r = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
          signal: AbortSignal.timeout(8000),
        }
      );
      results.whatsapp = r.ok ? "sent" : `error: ${r.status}`;
    } catch (e) {
      results.whatsapp = `error: ${e.message}`;
    }
  }

  console.log("[NOTIFY]", results, "\n" + textMsg);
  return results;
}

export async function sendPosReceiptAlert({ sale, pdfBuffer, lowStockTriggered = [] }) {
  const base = (process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000").replace(/\/+$/, "");
  const managerUrl = `${base}/?tab=approvals`;
  const storeUrl = `${base}/?tab=pos`;
  const receiptPdfUrl = `${base}/api/pos/sales/${encodeURIComponent(sale.invoiceNo)}/pdf`;
  const fmt = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });

  const taxSummary =
    sale.taxMode === "INTRA_STATE"
      ? `CGST ₹${fmt(sale.cgstTotal)} + SGST ₹${fmt(sale.sgstTotal)}`
      : `IGST ₹${fmt(sale.igstTotal)}`;

  const itemLines = (sale.items || [])
    .slice(0, 8)
    .map((it) => `• ${it.sku} × ${it.qty} — ₹${fmt(it.lineTotal)}`)
    .join("\n");

  const lowLine = lowStockTriggered.length
    ? `\n⚠️ *Low Stock Triggered:* ${lowStockTriggered.map((x) => `${x.sku} (${x.qtyAfter} left)`).join(", ")}`
    : "";

  const slackMsg =
    `🧾 *New POS Sale — ${escapeSlackText(sale.invoiceNo)}*\n` +
    `Customer: *${escapeSlackText(sale.customerName || "Walk-in Customer")}* (${escapeSlackText(sale.placeOfSupply)})\n` +
    `Total: *₹${fmt(sale.grandTotal)}*  |  ${taxSummary}\n` +
    `Payment: *${escapeSlackText(sale.paymentMethod)}* (\`${escapeSlackText(sale.paymentRef)}\`)\n` +
    `Cashier: ${escapeSlackText(sale.cashier || "Store User")}\n` +
    `${itemLines}${lowLine}\n\n` +
    `🔗 <${managerUrl}|Open Manager Dashboard>  •  <${storeUrl}|Open Store POS Dashboard>  •  <${receiptPdfUrl}|Download PDF Receipt>`;

  const results = { slack: "skipped", mode: "none" };

  // 1. Preferred: Native Slack PDF file attachment using Bot Token + Channel ID (3-step upload API)
  if (process.env.SLACK_BOT_TOKEN && process.env.SLACK_CHANNEL_ID && pdfBuffer) {
    try {
      const filename = `${sale.invoiceNo}_receipt.pdf`;
      const metaRes = await fetch(
        `https://slack.com/api/files.getUploadURLExternal?filename=${encodeURIComponent(filename)}&length=${pdfBuffer.length}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
          signal: AbortSignal.timeout(10000),
        }
      );
      const meta = await metaRes.json();
      if (!meta.ok) throw new Error(`getUploadURLExternal: ${meta.error}`);

      const uploadRes = await fetch(meta.upload_url, {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: pdfBuffer,
        signal: AbortSignal.timeout(15000),
      });
      if (!uploadRes.ok) throw new Error(`PDF upload failed: ${uploadRes.status}`);

      const completeRes = await fetch("https://slack.com/api/files.completeUploadExternal", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          files: [{ id: meta.file_id, title: `GST Receipt ${sale.invoiceNo}` }],
          channel_id: process.env.SLACK_CHANNEL_ID,
          initial_comment: slackMsg,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const complete = await completeRes.json();
      if (!complete.ok) throw new Error(`completeUploadExternal: ${complete.error}`);

      results.slack = "sent_with_pdf";
      results.mode = "bot_file_upload";
      console.log("[POS_NOTIFY]", results, sale.invoiceNo);
      return results;
    } catch (err) {
      console.warn("[POS_NOTIFY] Bot file upload failed, falling back to webhook:", err.message);
      results.slackUploadError = err.message;
    }
  }

  // 2. Fallback: Slack Incoming Webhook with clickable PDF receipt + both dashboard links
  if (process.env.SLACK_WEBHOOK_URL) {
    try {
      const r = await fetch(process.env.SLACK_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: slackMsg }),
        signal: AbortSignal.timeout(8000),
      });
      results.slack = r.ok ? "sent_with_links" : `error: ${r.status}`;
      results.mode = "webhook_links";
    } catch (e) {
      results.slack = `error: ${e.message}`;
    }
  }

  console.log("[POS_NOTIFY]", results, sale.invoiceNo);
  return results;
}

export async function sendPoAlert({ po, pdfBuffer }) {
  const base = (process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000").replace(/\/+$/, "");
  const managerUrl = `${base}/?tab=approvals`;
  const poPdfUrl = `${base}/api/purchase-orders/${encodeURIComponent(po.poNo)}/pdf`;
  const fmt = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const lines = (po.items || []).map((i) => `• ${i.sku} (${i.name}) × ${i.qty} — ₹${fmt(i.qty * i.unitCost)}`).join("\n");

  const slackMsg =
    `📦 *Purchase Order Drafted — ${escapeSlackText(po.poNo)}*\n` +
    `Vendor: *${escapeSlackText(po.vendor)}*\n` +
    `Est. Total: *₹${fmt(po.totalAmount)}*\n` +
    `Requested By: ${escapeSlackText(po.createdBy || "Store Manager")}\n${lines}\n\n` +
    `🔗 <${managerUrl}|Review in Approvals>  •  <${poPdfUrl}|Download PO PDF>`;

  const results = { slack: "skipped" };

  if (process.env.SLACK_BOT_TOKEN && process.env.SLACK_CHANNEL_ID && pdfBuffer) {
    try {
      const metaRes = await fetch(
        `https://slack.com/api/files.getUploadURLExternal?filename=${encodeURIComponent(`${po.poNo}.pdf`)}&length=${pdfBuffer.length}`,
        { headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` }, signal: AbortSignal.timeout(10000) }
      );
      const meta = await metaRes.json();
      if (!meta.ok) throw new Error(meta.error);
      await fetch(meta.upload_url, {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: pdfBuffer,
        signal: AbortSignal.timeout(15000),
      });
      const completeRes = await fetch("https://slack.com/api/files.completeUploadExternal", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          files: [{ id: meta.file_id, title: `Purchase Order ${po.poNo}` }],
          channel_id: process.env.SLACK_CHANNEL_ID,
          initial_comment: slackMsg,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const complete = await completeRes.json();
      if (!complete.ok) throw new Error(complete.error);
      results.slack = "sent_with_pdf";
      return results;
    } catch (e) {
      console.warn("[PO_NOTIFY] Bot upload failed, using webhook:", e.message);
    }
  }

  if (process.env.SLACK_WEBHOOK_URL) {
    try {
      const r = await fetch(process.env.SLACK_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: slackMsg }),
        signal: AbortSignal.timeout(8000),
      });
      results.slack = r.ok ? "sent_with_links" : `error: ${r.status}`;
    } catch (e) {
      results.slack = `error: ${e.message}`;
    }
  }
  console.log("[PO_NOTIFY]", results, po.poNo);
  return results;
}

export async function sendInvoiceReminderAlert({ invoices = [] }) {
  if (!invoices.length) return { slack: "skipped" };
  const base = (process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000").replace(/\/+$/, "");
  const fmt = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const lines = invoices.map((i) => `• *${escapeSlackText(i.invoice_no)}* (${escapeSlackText(i.vendor)}) — ₹${fmt(i.total_amount)} · ${escapeSlackText(i.status)}${i.due_date ? ` · due ${String(i.due_date).slice(0, 10)}` : ""}`).join("\n");
  const msg = `⏰ *Vendor Invoice Payment Reminder*\n${lines}\n\n🔗 <${base}/?tab=invoices|Open Invoices & Payments>`;
  if (process.env.SLACK_WEBHOOK_URL) {
    try {
      const r = await fetch(process.env.SLACK_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: msg }),
        signal: AbortSignal.timeout(8000),
      });
      return { slack: r.ok ? "sent" : `error: ${r.status}` };
    } catch (e) {
      return { slack: `error: ${e.message}` };
    }
  }
  console.log("[INV_REMIND]", msg);
  return { slack: "skipped" };
}