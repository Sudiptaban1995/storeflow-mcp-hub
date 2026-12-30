import PDFDocument from "pdfkit";
import { DEFAULT_STORE_CONFIG } from "./gst.js";

// Standard PDF Helvetica lacks the ₹ glyph, so format cleanly as "Rs." with sign before currency
function rs(n) {
  const num = Number(n || 0);
  const sign = num < 0 ? "- " : "";
  return `${sign}Rs. ${Math.abs(num).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function buildReceiptPdfBuffer(sale) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 40 });
      const chunks = [];
      doc.on("data", (c) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      const pageW = doc.page.width - 80;
      const startX = 40;
      const isIntra = sale.taxMode === "INTRA_STATE";

      // Header Banner
      doc.rect(startX, 36, pageW, 74).fill("#0f172a");
      doc.fillColor("#a5b4fc").fontSize(8.5).font("Helvetica-Bold")
        .text("TAX INVOICE  |  POINT OF SALE RECEIPT", startX + 16, 48);
      doc.fillColor("#ffffff").fontSize(17).font("Helvetica-Bold")
        .text(DEFAULT_STORE_CONFIG.storeName, startX + 16, 62);
      doc.fillColor("#cbd5e1").fontSize(8.5).font("Helvetica")
        .text(`${DEFAULT_STORE_CONFIG.storeAddress}  |  GSTIN: ${DEFAULT_STORE_CONFIG.storeGstin}`, startX + 16, 86);

      // Invoice Meta right side
      doc.fillColor("#ffffff").fontSize(11).font("Helvetica-Bold")
        .text(sale.invoiceNo, startX + pageW - 200, 50, { width: 184, align: "right" });
      const dateStr = new Date(sale.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
      doc.fillColor("#cbd5e1").fontSize(8).font("Helvetica")
        .text(`Date: ${dateStr} IST`, startX + pageW - 200, 68, { width: 184, align: "right" })
        .text(`Cashier: ${sale.cashier || "Store User"}`, startX + pageW - 200, 81, { width: 184, align: "right" });

      // Customer & Supply Info Box
      let y = 126;
      doc.roundedRect(startX, y, pageW, 56, 6).fillAndStroke("#f8fafc", "#e2e8f0");
      doc.fillColor("#64748b").fontSize(7.5).font("Helvetica-Bold")
        .text("BILL TO / CUSTOMER", startX + 12, y + 10)
        .text("PLACE OF SUPPLY & TAX MODE", startX + pageW / 2 + 10, y + 10);

      doc.fillColor("#0f172a").fontSize(9.5).font("Helvetica-Bold")
        .text(sale.customerName || "Walk-in Customer", startX + 12, y + 22);
      doc.fillColor("#475569").fontSize(8).font("Helvetica")
        .text(
          `${sale.customerPhone ? "Ph: " + sale.customerPhone + "  " : ""}${sale.customerGstin ? "|  GSTIN: " + sale.customerGstin : ""}`.trim() || "Retail Consumer Invoice",
          startX + 12,
          y + 36
        );

      doc.fillColor("#0f172a").fontSize(9).font("Helvetica-Bold")
        .text(`${sale.placeOfSupply} (Code: ${sale.placeOfSupplyCode})`, startX + pageW / 2 + 10, y + 22);
      doc.fillColor(isIntra ? "#059669" : "#4f46e5").fontSize(8).font("Helvetica-Bold")
        .text(
          isIntra
            ? `Intra-State (${sale.storeState}) — CGST + SGST`
            : `Inter-State (${sale.storeState} -> ${sale.placeOfSupply}) — IGST`,
          startX + pageW / 2 + 10,
          y + 36
        );

      // Line Items Table Header
      y = 198;
      const cols = [
        { label: "Item / SKU", x: startX + 8, w: 185, align: "left" },
        { label: "HSN", x: startX + 195, w: 42, align: "center" },
        { label: "Qty", x: startX + 239, w: 30, align: "right" },
        { label: "Rate", x: startX + 271, w: 62, align: "right" },
        { label: "GST%", x: startX + 335, w: 38, align: "right" },
        { label: isIntra ? "CGST+SGST" : "IGST", x: startX + 375, w: 68, align: "right" },
        { label: "Amount", x: startX + 445, w: 64, align: "right" },
      ];

      doc.rect(startX, y, pageW, 22).fill("#1e293b");
      doc.fillColor("#ffffff").fontSize(8).font("Helvetica-Bold");
      for (const c of cols) {
        doc.text(c.label, c.x, y + 7, { width: c.w, align: c.align });
      }
      y += 22;

      // Line Items Rows
      (sale.items || []).forEach((it, idx) => {
        if (y > 680) {
          doc.addPage();
          y = 48;
        }
        const rowH = 26;
        if (idx % 2 === 1) doc.rect(startX, y, pageW, rowH).fill("#f8fafc");
        doc.moveTo(startX, y + rowH).lineTo(startX + pageW, y + rowH).strokeColor("#e2e8f0").lineWidth(0.5).stroke();

        doc.fillColor("#0f172a").fontSize(8.5).font("Helvetica-Bold")
          .text(it.name.slice(0, 34), cols[0].x, y + 5, { width: cols[0].w });
        doc.fillColor("#64748b").fontSize(7).font("Helvetica")
          .text(it.sku, cols[0].x, y + 15, { width: cols[0].w });

        doc.fillColor("#334155").fontSize(8).font("Helvetica")
          .text(it.hsn || "8471", cols[1].x, y + 9, { width: cols[1].w, align: "center" })
          .text(String(it.qty), cols[2].x, y + 9, { width: cols[2].w, align: "right" })
          .text(Number(it.unit_price).toLocaleString("en-IN"), cols[3].x, y + 9, { width: cols[3].w, align: "right" })
          .text(`${it.gstRate}%`, cols[4].x, y + 9, { width: cols[4].w, align: "right" })
          .text(Number(it.totalTax).toFixed(2), cols[5].x, y + 9, { width: cols[5].w, align: "right" });

        doc.fillColor("#0f172a").fontSize(8.5).font("Helvetica-Bold")
          .text(Number(it.lineTotal).toLocaleString("en-IN", { minimumFractionDigits: 2 }), cols[6].x, y + 9, { width: cols[6].w, align: "right" });
        y += rowH;
      });

      // Totals Section
      y += 14;
      const totBoxX = startX + pageW - 230;
      const totBoxW = 230;

      // Payment Box on Left (customer-facing, clean — zero internal DB/demo jargon)
      doc.roundedRect(startX, y, 250, 82, 6).fillAndStroke("#f0fdf4", "#bbf7d0");
      doc.fillColor("#166534").fontSize(8).font("Helvetica-Bold")
        .text("PAYMENT DETAILS — PAID", startX + 12, y + 10);
      doc.fillColor("#0f172a").fontSize(10).font("Helvetica-Bold")
        .text(`Method: ${sale.paymentMethod}`, startX + 12, y + 27);
      doc.fillColor("#334155").fontSize(8.5).font("Helvetica")
        .text(`Ref / Auth ID: ${sale.paymentRef}`, startX + 12, y + 44);
      if (sale.paymentMethod === "CASH") {
        doc.text(`Tendered: ${rs(sale.cashTendered || sale.grandTotal)}   |   Change: ${rs(sale.changeDue || 0)}`, startX + 12, y + 60);
      } else if (sale.paymentMeta?.detail) {
        doc.text(String(sale.paymentMeta.detail), startX + 12, y + 60);
      }

      // Summary Totals on Right
      const addRow = (label, value, bold = false, color = "#334155") => {
        doc.fillColor(color).fontSize(bold ? 10 : 8.5).font(bold ? "Helvetica-Bold" : "Helvetica")
          .text(label, totBoxX, y, { width: 120, align: "left" })
          .text(value, totBoxX + 120, y, { width: totBoxW - 120, align: "right" });
        y += bold ? 18 : 14;
      };

      addRow("Subtotal:", rs(sale.subtotal));
      if (Number(sale.totalDiscount) > 0) addRow("Discount:", `- ${rs(sale.totalDiscount)}`, false, "#e11d48");
      addRow("Taxable Value:", rs(sale.taxableTotal));
      if (isIntra) {
        addRow("CGST:", rs(sale.cgstTotal));
        addRow("SGST:", rs(sale.sgstTotal));
      } else {
        addRow("IGST:", rs(sale.igstTotal));
      }
      if (Number(sale.roundOff) !== 0) addRow("Round Off:", rs(sale.roundOff));

      doc.moveTo(totBoxX, y).lineTo(totBoxX + totBoxW, y).strokeColor("#0f172a").lineWidth(1).stroke();
      y += 6;
      addRow("GRAND TOTAL:", rs(sale.grandTotal), true, "#0f172a");

      // Customer-facing footer (no internal low-stock alerts or system jargon on customer invoice)
      const footY = Math.max(y + 40, doc.page.height - 85);
      doc.moveTo(startX, footY).lineTo(startX + pageW, footY).strokeColor("#e2e8f0").lineWidth(0.5).stroke();
      doc.fillColor("#64748b").fontSize(8).font("Helvetica")
        .text("Thank you for shopping with us! Goods once sold are covered under standard manufacturer warranty.", startX, footY + 10, { width: pageW, align: "center" })
        .text(`This is a computer-generated GST tax invoice  |  ${DEFAULT_STORE_CONFIG.storePhone}`, startX, footY + 23, { width: pageW, align: "center" });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
