// Indian GST State/UT Registry (official GSTIN 2-digit state codes)
export const INDIAN_STATES = [
  { code: "01", name: "Jammu & Kashmir" },
  { code: "02", name: "Himachal Pradesh" },
  { code: "03", name: "Punjab" },
  { code: "04", name: "Chandigarh" },
  { code: "05", name: "Uttarakhand" },
  { code: "06", name: "Haryana" },
  { code: "07", name: "Delhi" },
  { code: "08", name: "Rajasthan" },
  { code: "09", name: "Uttar Pradesh" },
  { code: "10", name: "Bihar" },
  { code: "11", name: "Sikkim" },
  { code: "12", name: "Arunachal Pradesh" },
  { code: "13", name: "Nagaland" },
  { code: "14", name: "Manipur" },
  { code: "15", name: "Mizoram" },
  { code: "16", name: "Tripura" },
  { code: "17", name: "Meghalaya" },
  { code: "18", name: "Assam" },
  { code: "19", name: "West Bengal" },
  { code: "20", name: "Jharkhand" },
  { code: "21", name: "Odisha" },
  { code: "22", name: "Chhattisgarh" },
  { code: "23", name: "Madhya Pradesh" },
  { code: "24", name: "Gujarat" },
  { code: "26", name: "Dadra & Nagar Haveli and Daman & Diu" },
  { code: "27", name: "Maharashtra" },
  { code: "29", name: "Karnataka" },
  { code: "30", name: "Goa" },
  { code: "31", name: "Lakshadweep" },
  { code: "32", name: "Kerala" },
  { code: "33", name: "Tamil Nadu" },
  { code: "34", name: "Puducherry" },
  { code: "35", name: "Andaman & Nicobar Islands" },
  { code: "36", name: "Telangana" },
  { code: "37", name: "Andhra Pradesh" },
  { code: "38", name: "Ladakh" },
];

export const DEFAULT_STORE_CONFIG = {
  storeName: process.env.STORE_NAME || "StoreFlow Electronics Hub",
  storeGstin: process.env.STORE_GSTIN || "19AABCS1429B1Z5",
  storeState: process.env.STORE_STATE || "West Bengal",
  storeStateCode: process.env.STORE_STATE_CODE || "19",
  storeAddress: process.env.STORE_ADDRESS || "Park Street, Kolkata, West Bengal - 700016",
  storePhone: process.env.STORE_PHONE || "+91 98300 12345",
  upiId: process.env.STORE_UPI_ID || "storeflow@upi",
};

// Default HSN & GST% lookup by SKU / category / product keyword
export function getSkuTaxProfile(item = {}) {
  const sku = String(item.sku || "").toUpperCase();
  const cat = String(item.category || "").toLowerCase();
  const name = String(item.name || "").toLowerCase();

  // Explicit per-item override if present in DB
  if (item.hsn_code && item.gst_rate !== undefined && item.gst_rate !== null) {
    return { hsn: String(item.hsn_code), gstRate: Number(item.gst_rate) };
  }

  const bySku = {
    "SKU-101": { hsn: "8518", gstRate: 18 },
    "SKU-102": { hsn: "8471", gstRate: 18 },
    "SKU-103": { hsn: "8471", gstRate: 18 },
    "SKU-104": { hsn: "8471", gstRate: 18 },
    "SKU-105": { hsn: "8504", gstRate: 18 },
    "SKU-106": { hsn: "4202", gstRate: 12 },
    "SKU-107": { hsn: "8525", gstRate: 18 },
    "SKU-204": { hsn: "8471", gstRate: 18 },
    "SKU-205": { hsn: "8471", gstRate: 18 },
    "SKU-206": { hsn: "9403", gstRate: 18 },
    "SKU-1100": { hsn: "8443", gstRate: 18 },
    "SKU-301": { hsn: "8528", gstRate: 28 }, // Large monitor 24"+ -> 18/28 slab demo
    "SKU-302": { hsn: "8518", gstRate: 18 },
    "SKU-303": { hsn: "8518", gstRate: 18 },
    "SKU-304": { hsn: "8471", gstRate: 18 },
    "SKU-305": { hsn: "8507", gstRate: 18 },
    "SKU-306": { hsn: "8517", gstRate: 18 },
    "SKU-307": { hsn: "8471", gstRate: 18 },
    "SKU-308": { hsn: "8518", gstRate: 18 },
    "SKU-309": { hsn: "8504", gstRate: 18 },
    "SKU-310": { hsn: "8517", gstRate: 18 },
  };
  if (bySku[sku]) return bySku[sku];

  if (cat.includes("bag") || name.includes("sleeve")) return { hsn: "4202", gstRate: 12 };
  if (name.includes("tv") || name.includes("monitor")) return { hsn: "8528", gstRate: 18 };
  if (name.includes("printer")) return { hsn: "8443", gstRate: 18 };
  if (name.includes("earbud") || name.includes("headphone") || name.includes("speaker")) return { hsn: "8518", gstRate: 18 };
  if (name.includes("charger") || name.includes("adapter")) return { hsn: "8504", gstRate: 18 };
  if (name.includes("power bank")) return { hsn: "8507", gstRate: 18 };
  if (name.includes("router") || name.includes("watch")) return { hsn: "8517", gstRate: 18 };
  return { hsn: "8471", gstRate: 18 };
}

export function findStateByNameOrCode(val) {
  const q = String(val || "").trim().toLowerCase();
  if (!q) return INDIAN_STATES.find((s) => s.code === DEFAULT_STORE_CONFIG.storeStateCode) || INDIAN_STATES[18];
  return (
    INDIAN_STATES.find((s) => s.code === q || s.name.toLowerCase() === q) ||
    INDIAN_STATES.find((s) => s.name.toLowerCase().includes(q)) ||
    { code: DEFAULT_STORE_CONFIG.storeStateCode, name: DEFAULT_STORE_CONFIG.storeState }
  );
}

const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

export function calculateGstInvoice({
  items = [],
  storeState = DEFAULT_STORE_CONFIG.storeState,
  placeOfSupply = DEFAULT_STORE_CONFIG.storeState,
  billDiscountPct = 0,
}) {
  const seller = findStateByNameOrCode(storeState);
  const buyer = findStateByNameOrCode(placeOfSupply);
  const isIntraState = seller.code === buyer.code;
  const taxMode = isIntraState ? "INTRA_STATE" : "INTER_STATE";

  const discPct = Math.min(Math.max(Number(billDiscountPct || 0), 0), 50);

  let subtotal = 0;
  let totalDiscount = 0;
  let taxableTotal = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;

  const computedItems = items.map((line) => {
    const qty = Math.max(1, Math.floor(Number(line.qty || 1)));
    const unitPrice = Math.max(0, Number(line.unit_price || 0));
    const lineGross = r2(qty * unitPrice);
    const lineDiscPct = Math.min(Math.max(Number(line.discountPct || 0), 0), 50);
    const lineDiscount = r2(lineGross * (lineDiscPct / 100));
    const afterLineDisc = r2(lineGross - lineDiscount);
    const billShareDisc = r2(afterLineDisc * (discPct / 100));
    const taxableValue = r2(afterLineDisc - billShareDisc);

    const gstRate = Number(line.gstRate ?? getSkuTaxProfile(line).gstRate);
    const hsn = String(line.hsn || getSkuTaxProfile(line).hsn);
    const totalTax = r2(taxableValue * (gstRate / 100));
    const cgstRate = isIntraState ? r2(gstRate / 2) : 0;
    const sgstRate = isIntraState ? r2(gstRate / 2) : 0;
    const igstRate = isIntraState ? 0 : gstRate;
    const cgstAmt = isIntraState ? r2(totalTax / 2) : 0;
    const sgstAmt = isIntraState ? r2(totalTax - cgstAmt) : 0;
    const igstAmt = isIntraState ? 0 : totalTax;
    const lineTotal = r2(taxableValue + totalTax);

    subtotal = r2(subtotal + lineGross);
    totalDiscount = r2(totalDiscount + lineDiscount + billShareDisc);
    taxableTotal = r2(taxableTotal + taxableValue);
    cgstTotal = r2(cgstTotal + cgstAmt);
    sgstTotal = r2(sgstTotal + sgstAmt);
    igstTotal = r2(igstTotal + igstAmt);

    return {
      sku: String(line.sku || "").trim().toUpperCase(),
      name: String(line.name || ""),
      category: String(line.category || "Electronics"),
      qty,
      unit_price: unitPrice,
      hsn,
      gstRate,
      lineDiscount: r2(lineDiscount + billShareDisc),
      taxableValue,
      cgstRate,
      sgstRate,
      igstRate,
      cgstAmt,
      sgstAmt,
      igstAmt,
      totalTax,
      lineTotal,
    };
  });

  const taxTotal = r2(cgstTotal + sgstTotal + igstTotal);
  const rawGrand = r2(taxableTotal + taxTotal);
  const grandTotal = Math.round(rawGrand);
  const roundOff = r2(grandTotal - rawGrand);

  return {
    storeState: seller.name,
    storeStateCode: seller.code,
    placeOfSupply: buyer.name,
    placeOfSupplyCode: buyer.code,
    isIntraState,
    taxMode,
    billDiscountPct: discPct,
    items: computedItems,
    subtotal,
    totalDiscount,
    taxableTotal,
    cgstTotal,
    sgstTotal,
    igstTotal,
    taxTotal,
    roundOff,
    rawGrand,
    grandTotal,
  };
}
