import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import "dotenv/config";
import { extractInvoiceFromFile } from "./orchestrator.js";
import { hasAssociateLoggedInToday } from "./auth.js";

const processedMessageIds = new Set();

export async function pollGmailForInvoices(queueApprovalFn) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return { skipped: true, reason: "SMTP_USER / SMTP_PASS not set" };
  }

  if (hasAssociateLoggedInToday()) {
    return { skipped: true, reason: "Associate already logged in today" };
  }

  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    logger: false,
  });

  const queued = [];
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      for await (const msg of client.fetch({ seen: false, subject: "invoice" }, { envelope: true, source: true })) {
        const msgId = msg.envelope?.messageId || String(msg.uid);
        if (processedMessageIds.has(msgId)) continue;

        const parsed = await simpleParser(msg.source);
        const attachments = (parsed.attachments || []).filter((a) =>
          /^(application\/pdf|image\/(png|jpeg|jpg))$/i.test(a.contentType || "")
        );
        if (!attachments.length) continue;

        let anyParsed = false;
        let allSucceeded = true;
        for (const att of attachments) {
          try {
            const ext = await extractInvoiceFromFile(att.content, att.contentType);
            const result = await queueApprovalFn({
              requestedBy: "Gmail Auto-Ingest (No Associate Today)",
              title: `Auto Invoice ${ext.invoiceNo || att.filename} (${ext.vendor || parsed.from?.text || "Vendor"})`,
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
            queued.push({ invoiceNo: ext.invoiceNo, token: result.token });
            anyParsed = true;
          } catch (err) {
            allSucceeded = false;
            console.error("[INVOICE_WATCHER] Attachment parse failed:", att.filename, err.message);
          }
        }

        if (anyParsed && allSucceeded) {
          processedMessageIds.add(msgId);
          await client.messageFlagsAdd(msg.uid, ["\\Seen"], { uid: true });
        }
      }
    } finally {
      lock.release();
    }
  } catch (err) {
    console.error("[INVOICE_WATCHER] IMAP error:", err.message);
    return { error: err.message };
  } finally {
    await client.logout().catch(() => {});
  }

  return { queued };
}