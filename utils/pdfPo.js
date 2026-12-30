import PDFDocument from "pdfkit";
import { DEFAULT_STORE_CONFIG } from "./gst.js";

function rs(n) {
  const num = Number(n || 0);
  const sign = num < 0 ? "- " : "";
  return `${sign}Rs. ${Math.abs(num).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function buildPurchaseOrderPdfBuffer(po) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 40 });
      const chunks = [];
      doc.on("data", (c) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      const pageW = doc.page.width - 80;
      const startX = 40;

      // Header Banner
      doc.rect(startX, 36, pageW, 74).fill("#1e293b");
      doc.fillColor("#93c5fd").fontSize(8.5).font("Helvetica-Bold")
        .text("PURCHASE ORDER  |  REPLENISHMENT REQUEST", startX + 16, 48);
      doc.fillColor("#ffffff").fontSize(17).font("Helvetica-Bold")
        .text(DEFAULT_STORE_CONFIG.storeName, startX + 16, 62);
      doc.fillColor("#cbd5e1").fontSize(8.5).font("Helvetica")
        .text(`${DEFAULT_STORE_CONFIG.storeAddress}  |  GSTIN: ${DEFAULT_STORE_CONFIG.storeGstin}`, startX + 16, 86);

      doc.fillColor("#ffffff").fontSize(11).font("Helvetica-Bold")
        .text(po.poNo, startX + pageW - 190, 50, { width: 174, align: "right" });
      doc.fillColor("#cbd5e1").fontSize(8).font("Helvetica")
        .text(`Issued: ${new Date(po.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST`, startX + pageW - 190, 68, { width: 174, align: "right" })
        .text(`Status: ${po.status || "PENDING APPROVAL"}`, startX + pageW - 190, 81, { width: 174, align: "right" });

      // Vendor & Ship-To
      let y = 126;
      doc.roundedRect(startX, y, pageW, 56, 6).fillAndStroke("#f8fafc", "#e2e8f0");
      doc.fillColor("#64748b").fontSize(7.5).font("Helvetica-Bold")
        .text("VENDOR / SUPPLIER", startX + 12, y + 10)
        .text("SHIP TO / REQUESTED BY", startX + pageW / 2 + 10, y + 10);

      doc.fillColor("#0f172a").fontSize(10).font("Helvetica-Bold")
        .text(po.vendor || "Preferred Electronics Supplier", startX + 12, y + 23);
      doc.fillColor("#475569").fontSize(8).font("Helvetica")
        .text(po.vendorEmail || "Standard Dispatch Terms · Net 15 Days", startX + 12, y + 37);

      doc.fillColor("#0f172a").fontSize(9.5).font("Helvetica-Bold")
        .text(DEFAULT_STORE_CONFIG.storeName, startX + pageW / 2 + 10, y + 23);
      doc.fillColor("#475569").fontSize(8).font("Helvetica")
        .text(`Requested by: ${po.createdBy || "Store Manager"}`, startX + pageW / 2 + 10, y + 37);

      // Items Table
      y = 198;
      const cols = [
        { label: "SKU", x: startX + 10, w: 66, align: "left" },
        { label: "Item Description", x: startX + 80, w: 215, align: "left" },
        { label: "Order Qty", x: startX + 300, w: 58, align: "right" },
        { label: "Est. Rate", x: startX + 362, w: 72, align: "right" },
        { label: "Est. Amount", x: startX + 438, w: 70, align: "right" },
      ];

      doc.rect(startX, y, pageW, 22).fill("#0f172a");
      doc.fillColor("#ffffff").fontSize(8).font("Helvetica-Bold");
      for (const c of cols) doc.text(c.label, c.x, y + 7, { width: c.w, align: c.align });
      y += 22;

      (po.items || []).forEach((it, idx) => {
        if (y > 680) {
          doc.addPage();
          y = 48;
        }
        const rowH = 26;
        if (idx % 2 === 1) doc.rect(startX, y, pageW, rowH).fill("#f8fafc");
        doc.moveTo(startX, y + rowH).lineTo(startX + pageW, y + rowH).strokeColor("#e2e8f0").lineWidth(0.5).stroke();

        const lineTotal = Number(it.qty || 0) * Number(it.unitCost || 0);
        doc.fillColor("#334155").fontSize(8).font("Helvetica-Bold")
          .text(it.sku, cols[0].x, y + 9, { width: cols[0].w });
        doc.fillColor("#0f172a").fontSize(8.5).font("Helvetica")
          .text(String(it.name || it.sku).slice(0, 40), cols[1].x, y + 9, { width: cols[1].w });
        doc.fillColor("#0f172a").fontSize(8.5).font("Helvetica-Bold")
          .text(String(it.qty), cols[2].x, y + 9, { width: cols[2].w, align: "right" });
        doc.fillColor("#475569").fontSize(8).font("Helvetica")
          .text(Number(it.unitCost || 0).toLocaleString("en-IN"), cols[3].x, y + 9, { width: cols[3].w, align: "right" });
        doc.fillColor("#0f172a").fontSize(8.5).font("Helvetica-Bold")
          .text(lineTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 }), cols[4].x, y + 9, { width: cols[4].w, align: "right" });
        y += rowH;
      });

      y += 16;
      doc.roundedRect(startX, y, 250, 62, 6).fillAndStroke("#f8fafc", "#e2e8f0");
      doc.fillColor("#475569").fontSize(7.5).font("Helvetica-Bold").text("NOTES / TERMS", startX + 12, y + 10);
      doc.fillColor("#334155").fontSize(8).font("Helvetica")
        .text(po.notes || "Please confirm availability & expected delivery date within 24 hours. Taxes (GST) applicable as per tax invoice.", startX + 12, y + 23, { width: 226 });

      const totX = startX + pageW - 220;
      doc.fillColor("#475569").fontSize(9).font("Helvetica").text("Estimated PO Value:", totX, y + 12, { width: 115 });
      doc.fillColor("#0f172a").fontSize(12).font("Helvetica-Bold").text(rs(po.totalAmount), totX + 105, y + 10, { width: 115, align: "right" });
      doc.fillColor("#64748b").fontSize(7.5).font("Helvetica")
        .text("(Excl. GST unless specified on supplier invoice)", totX, y + 32, { width: 220, align: "right" });

      const footY = Math.max(y + 90, doc.page.height - 80);
      doc.moveTo(startX, footY).lineTo(startX + pageW, footY).strokeColor("#e2e8f0").lineWidth(0.5).stroke();
      doc.fillColor("#64748b").fontSize(8).font("Helvetica")
        .text(`Authorized Purchase Order · ${DEFAULT_STORE_CONFIG.storeName} · ${DEFAULT_STORE_CONFIG.storePhone}`, startX, footY + 12, { width: pageW, align: "center" });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
