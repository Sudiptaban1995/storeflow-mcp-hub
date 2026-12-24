import nodemailer from "nodemailer";
import "dotenv/config";

export async function sendApprovalAlerts({ id, token, title, summary, amount }) {
  const base = (process.env.APP_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
  const approveUrl = `${base}/api/approvals/${token}/approve`;
  const rejectUrl = `${base}/api/approvals/${token}/reject`;
  const textMsg =
    `StoreFlow AI Approval (${id})\n` +
    `${title}\n${summary}\nValue: ₹${Number(amount).toLocaleString("en-IN")}\n` +
    `Approve: ${approveUrl}\nReject: ${rejectUrl}`;

  const results = { email: "skipped", slack: "skipped", whatsapp: "skipped" };

  // 1. Email (Gmail App Password)
  if (process.env.SMTP_USER && process.env.SMTP_PASS && process.env.MANAGER_EMAIL) {
    try {
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      });
      await transporter.sendMail({
        from: process.env.SMTP_USER,
        to: process.env.MANAGER_EMAIL,
        subject: `[Action Required] Approve ${id}: ${title}`,
        html: `
          <h3>${title}</h3>
          <p>${summary.replace(/\n/g, "<br/>")}</p>
          <p><strong>Est. Value:</strong> ₹${Number(amount).toLocaleString("en-IN")}</p>
          <p>
            <a href="${approveUrl}" style="background:#059669;color:#fff;padding:10px 16px;text-decoration:none;border-radius:6px;margin-right:8px;">Approve &amp; Update DB</a>
            <a href="${rejectUrl}" style="background:#e11d48;color:#fff;padding:10px 16px;text-decoration:none;border-radius:6px;">Reject</a>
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
          text: `*StoreFlow AI Approval (${id})*\n>${title}\n>${summary}\n>Value: ₹${Number(amount).toLocaleString("en-IN")}\n<${approveUrl}|Approve>  |  <${rejectUrl}|Reject>`,
        }),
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