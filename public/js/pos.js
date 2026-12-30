// StoreFlow AI — Interactive POS Billing Terminal (Indian State-Wise GST + Scanner + Cash/Card/UPI + Receipt + Slack PDF)
(function () {
  let posConfig = {
    store: {
      storeName: "StoreFlow Electronics Hub",
      storeGstin: "19AABCS1429B1Z5",
      storeState: "West Bengal",
      storeStateCode: "19",
      storeAddress: "Park Street, Kolkata, West Bengal - 700016",
      storePhone: "+91 98300 12345",
      upiId: "storeflow@upi",
    },
    states: [],
  };

  let posItems = [];        // Enriched live SKUs with hsn & gstRate
  let posCart = [];         // [{ sku, qty, discountPct }]
  let posSales = [];        // Recent sales receipts
  let posCategory = "ALL";
  let posPlaceOfSupply = "West Bengal";
  let posBillDiscountPct = 0;
  let posSoundEnabled = true;
  let posPaymentMethod = null;
  let posLastSale = null;
  let html5QrScanner = null;
  let posCardNetwork = "Visa";

  const fmtINR = (n) => {
    const num = Number(n || 0);
    const sign = num < 0 ? "−" : "";
    return `${sign}₹${Math.abs(num).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  const fmtINR0 = (n) => {
    const num = Number(n || 0);
    const sign = num < 0 ? "−" : "";
    return `${sign}₹${Math.abs(num).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
  };
  const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
  const esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

  function playBeep(freq = 880, dur = 0.08) {
    if (!posSoundEnabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = freq;
      osc.type = "sine";
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
      osc.start();
      osc.stop(ctx.currentTime + dur);
    } catch {}
  }

  function showToast(msg, isErr = false) {
    if (typeof window.toast === "function") window.toast(msg, isErr);
  }

  function getItemBySku(sku) {
    const code = String(sku || "").trim().toUpperCase();
    return posItems.find((i) => String(i.sku || "").toUpperCase() === code) || null;
  }

  function getSellerState() {
    return posConfig.states.find((s) => s.name.toLowerCase() === String(posConfig.store.storeState || "").toLowerCase()) ||
      { code: posConfig.store.storeStateCode || "19", name: posConfig.store.storeState || "West Bengal" };
  }

  function getBuyerState() {
    return posConfig.states.find((s) => s.name === posPlaceOfSupply) || getSellerState();
  }

  function computeCartTotals() {
    const seller = getSellerState();
    const buyer = getBuyerState();
    const isIntra = seller.code === buyer.code;
    const discPct = Math.min(Math.max(Number(posBillDiscountPct || 0), 0), 50);

    let subtotal = 0, totalDiscount = 0, taxableTotal = 0, cgstTotal = 0, sgstTotal = 0, igstTotal = 0;

    const lines = posCart
      .map((c) => {
        const item = getItemBySku(c.sku);
        if (!item) return null;
        const qty = Math.min(Math.max(1, c.qty), Number(item.qty || 0));
        const unitPrice = Number(item.unit_price || 0);
        const gross = r2(qty * unitPrice);
        const lineDisc = r2(gross * (Math.min(Math.max(Number(c.discountPct || 0), 0), 50) / 100));
        const afterLine = r2(gross - lineDisc);
        const billDisc = r2(afterLine * (discPct / 100));
        const taxable = r2(afterLine - billDisc);
        const gstRate = Number(item.gstRate ?? 18);
        const totalTax = r2(taxable * (gstRate / 100));
        const cgst = isIntra ? r2(totalTax / 2) : 0;
        const sgst = isIntra ? r2(totalTax - cgst) : 0;
        const igst = isIntra ? 0 : totalTax;

        subtotal = r2(subtotal + gross);
        totalDiscount = r2(totalDiscount + lineDisc + billDisc);
        taxableTotal = r2(taxableTotal + taxable);
        cgstTotal = r2(cgstTotal + cgst);
        sgstTotal = r2(sgstTotal + sgst);
        igstTotal = r2(igstTotal + igst);

        return {
          ...item,
          qty,
          unitPrice,
          gross,
          taxable,
          gstRate,
          cgst,
          sgst,
          igst,
          totalTax,
          lineTotal: r2(taxable + totalTax),
        };
      })
      .filter(Boolean);

    const taxTotal = r2(cgstTotal + sgstTotal + igstTotal);
    const rawGrand = r2(taxableTotal + taxTotal);
    const grandTotal = Math.round(rawGrand);
    const roundOff = r2(grandTotal - rawGrand);

    return {
      seller,
      buyer,
      isIntra,
      taxMode: isIntra ? "INTRA_STATE" : "INTER_STATE",
      lines,
      subtotal,
      totalDiscount,
      taxableTotal,
      cgstTotal,
      sgstTotal,
      igstTotal,
      taxTotal,
      roundOff,
      grandTotal,
    };
  }

  window.initPosTerminal = async function () {
    const grid = document.getElementById("pos-catalog");
    if (grid && !posItems.length) {
      grid.innerHTML = Array.from({ length: 6 }, () => `<div class="sf-skeleton h-24 rounded-2xl"></div>`).join("");
    }
    if (typeof window.startTopProgress === "function") window.startTopProgress();
    try {
      const [cfgRes, invRes, salesRes] = await Promise.all([
        fetch("/api/pos/config", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/inventory/enriched", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/pos/sales", { cache: "no-store" }).then((r) => r.json()),
      ]);
      if (cfgRes?.store) posConfig = cfgRes;
      posItems = Array.isArray(invRes?.items) ? invRes.items : [];
      posSales = Array.isArray(salesRes?.items) ? salesRes.items : [];
      if (!posPlaceOfSupply || !posConfig.states.some((s) => s.name === posPlaceOfSupply)) {
        posPlaceOfSupply = posConfig.store.storeState || "West Bengal";
      }
      renderPosMeta();
      renderPosCategories();
      renderPosCatalog();
      renderPosCart();
      updateTodaySalesBadge();
    } catch (err) {
      showToast("POS load failed: " + err.message, true);
    } finally {
      if (typeof window.endTopProgress === "function") window.endTopProgress();
    }
  };

  window.resetPosState = function () {
    posCart = [];
    posBillDiscountPct = 0;
    posLastSale = null;
    stopCameraScanner();
  };

  function updateTodaySalesBadge() {
    const badge = document.getElementById("pos-today-stats");
    if (!badge) return;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const todaySales = posSales.filter((s) => {
      try {
        return new Date(s.createdAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) === today;
      } catch {
        return false;
      }
    });
    const rev = todaySales.reduce((a, s) => a + Number(s.grandTotal || 0), 0);
    badge.textContent = `${todaySales.length} sale${todaySales.length === 1 ? "" : "s"} · ${fmtINR0(rev)}`;
  }

  function renderPosMeta() {
    const storeLbl = document.getElementById("pos-store-meta");
    if (storeLbl) {
      storeLbl.textContent = `${posConfig.store.storeName} · GSTIN ${posConfig.store.storeGstin} · Home: ${posConfig.store.storeStateCode}-${posConfig.store.storeState}`;
    }
    const sel = document.getElementById("pos-state-select");
    if (sel) {
      sel.innerHTML = posConfig.states
        .map((s) => `<option value="${esc(s.name)}" ${s.name === posPlaceOfSupply ? "selected" : ""}>${esc(s.code)} - ${esc(s.name)}</option>`)
        .join("");
    }
  }

  function renderPosCategories() {
    const box = document.getElementById("pos-cat-pills");
    if (!box) return;
    const cats = ["ALL", ...new Set(posItems.map((i) => i.category || "Electronics"))];
    box.innerHTML = cats
      .map((c) => {
        const active = c === posCategory;
        const count = c === "ALL" ? posItems.length : posItems.filter((i) => (i.category || "Electronics") === c).length;
        return `<button type="button" data-pos-cat="${esc(c)}" class="px-3 py-1 rounded-full text-[11px] font-semibold transition whitespace-nowrap ${
          active ? "bg-slate-900 text-white shadow-sm" : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
        }">${esc(c === "ALL" ? "All Items" : c)} <span class="${active ? "text-slate-300" : "text-slate-400"}">(${count})</span></button>`;
      })
      .join("");
  }

  function renderPosCatalog() {
    const grid = document.getElementById("pos-catalog");
    if (!grid) return;
    const q = (document.getElementById("pos-search")?.value || "").trim().toLowerCase();
    const filtered = posItems.filter((i) => {
      if (posCategory !== "ALL" && (i.category || "Electronics") !== posCategory) return false;
      if (q) {
        const hay = `${i.sku} ${i.name} ${i.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      grid.innerHTML = `<div class="col-span-full bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-xs text-slate-400">No matching products found.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((it) => {
        const qty = Number(it.qty || 0);
        const reorder = Number(it.reorder_level || 10);
        const inCart = posCart.find((c) => c.sku === it.sku)?.qty || 0;
        const isOut = qty <= 0;
        const isLow = qty > 0 && qty < reorder;
        const imgSrc = window.getProductImageSrc ? window.getProductImageSrc(it) : "";
        return `
          <button type="button" data-pos-add="${esc(it.sku)}" ${isOut ? "disabled" : ""}
            class="group relative text-left bg-white rounded-2xl border ${inCart ? "border-indigo-500 ring-2 ring-indigo-100" : "border-slate-200 hover:border-indigo-300"} p-3 shadow-sm hover:shadow-md transition flex items-center gap-3 ${isOut ? "opacity-50 cursor-not-allowed" : "active:scale-[0.98]"}">
            ${inCart ? `<span class="absolute -top-2 -right-2 min-w-[22px] h-[22px] px-1.5 rounded-full bg-indigo-600 text-white text-[11px] font-bold flex items-center justify-center shadow">${inCart}</span>` : ""}
            <img src="${imgSrc}" alt="${esc(it.name)}" class="w-16 h-16 rounded-xl object-cover shrink-0 border border-slate-100 bg-slate-50" />
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="font-mono text-[10px] font-bold text-slate-400">${esc(it.sku)}</span>
                <span class="px-1.5 py-0.5 rounded bg-slate-100 text-[9px] font-semibold text-slate-600">GST ${esc(it.gstRate ?? 18)}%</span>
              </div>
              <div class="text-xs font-bold text-slate-900 leading-snug line-clamp-2 mt-0.5 group-hover:text-indigo-700">${esc(it.name)}</div>
              <div class="flex items-center justify-between gap-2 mt-1.5">
                <span class="text-sm font-extrabold tabular-nums text-slate-900">${fmtINR0(it.unit_price)}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  isOut ? "bg-rose-100 text-rose-700" : inCart ? "bg-indigo-100 text-indigo-700" : isLow ? "bg-amber-100 text-amber-800" : "bg-emerald-50 text-emerald-700"
                }">${isOut ? "Out" : inCart ? `✓ In Cart (${qty})` : `${qty} left`}</span>
              </div>
            </div>
          </button>`;
      })
      .join("");
  }

  function addSkuToCart(skuRaw, { incrementIfExists = false } = {}) {
    const code = String(skuRaw || "").trim().toUpperCase();
    if (!code) return;
    // Also match by exact product name substring if user pressed Enter on search
    let item = getItemBySku(code);
    if (!item) {
      item = posItems.find((i) => i.name.toLowerCase().includes(code.toLowerCase()));
    }
    if (!item) {
      playBeep(260, 0.14);
      showToast(`SKU "${code}" not found in inventory.`, true);
      return;
    }
    const maxQty = Number(item.qty || 0);
    if (maxQty <= 0) {
      playBeep(260, 0.14);
      showToast(`${item.sku} is out of stock.`, true);
      return;
    }
    const existing = posCart.find((c) => c.sku === item.sku);
    if (existing) {
      if (!incrementIfExists) {
        showToast(`${item.name} is already in cart — use + / − to adjust qty.`);
        return;
      }
      if (existing.qty >= maxQty) {
        playBeep(300, 0.12);
        showToast(`Only ${maxQty} units of ${item.sku} available.`, true);
        return;
      }
      existing.qty += 1;
    } else {
      posCart.push({ sku: item.sku, qty: 1, discountPct: 0 });
    }
    playBeep(880, 0.07);
    renderPosCatalog();
    renderPosCart();
  }

  function changeCartQty(sku, delta) {
    const idx = posCart.findIndex((c) => c.sku === sku);
    if (idx === -1) return;
    const item = getItemBySku(sku);
    const maxQty = Number(item?.qty || 0);
    const next = posCart[idx].qty + delta;
    if (next <= 0) {
      posCart.splice(idx, 1);
    } else if (next > maxQty) {
      showToast(`Max available stock for ${sku} is ${maxQty}.`, true);
      return;
    } else {
      posCart[idx].qty = next;
    }
    renderPosCatalog();
    renderPosCart();
  }

  function renderPosCart() {
    const calc = computeCartTotals();
    const taxBadge = document.getElementById("pos-tax-badge");
    if (taxBadge) {
      taxBadge.className = `px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
        calc.isIntra ? "bg-emerald-100 text-emerald-800" : "bg-indigo-100 text-indigo-800"
      }`;
      taxBadge.textContent = calc.isIntra ? "INTRA-STATE · CGST + SGST" : "INTER-STATE · IGST";
    }

    const listEl = document.getElementById("pos-cart-items");
    if (listEl) {
      if (!calc.lines.length) {
        listEl.innerHTML = `<div class="py-10 text-center space-y-1">
          <div class="text-2xl">🛒</div>
          <div class="text-xs font-semibold text-slate-500">Cart is empty</div>
          <div class="text-[11px] text-slate-400">Scan a barcode or tap any electronics item on the left</div>
        </div>`;
      } else {
        listEl.innerHTML = calc.lines
          .map((l) => {
            const imgSrc = window.getProductImageSrc ? window.getProductImageSrc(l) : "";
            return `
              <div class="flex items-center gap-2.5 py-2.5 border-b border-slate-100 last:border-0">
                <img src="${imgSrc}" alt="${esc(l.name)}" class="w-11 h-11 rounded-lg object-cover border border-slate-100 shrink-0" />
                <div class="min-w-0 flex-1">
                  <div class="text-xs font-bold text-slate-900 truncate">${esc(l.name)}</div>
                  <div class="text-[10px] text-slate-400 font-mono">${esc(l.sku)} · HSN ${esc(l.hsn)} · GST ${l.gstRate}%</div>
                  <div class="flex items-center gap-2 mt-1">
                    <button type="button" data-cart-dec="${esc(l.sku)}" class="w-6 h-6 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700">−</button>
                    <span class="text-xs font-bold tabular-nums w-5 text-center">${l.qty}</span>
                    <button type="button" data-cart-inc="${esc(l.sku)}" class="w-6 h-6 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700">+</button>
                    <span class="text-[10px] text-slate-400">× ${fmtINR0(l.unitPrice)}</span>
                  </div>
                </div>
                <div class="text-right shrink-0">
                  <div class="text-xs font-extrabold tabular-nums text-slate-900">${fmtINR(l.lineTotal)}</div>
                  <div class="text-[9px] text-slate-400">Tax ${fmtINR(l.totalTax)}</div>
                  <button type="button" data-cart-rm="${esc(l.sku)}" class="text-[10px] text-rose-500 hover:text-rose-700 font-semibold mt-0.5">Remove</button>
                </div>
              </div>`;
          })
          .join("");
      }
    }

    const totalsEl = document.getElementById("pos-totals");
    if (totalsEl) {
      const totalQty = calc.lines.reduce((s, l) => s + l.qty, 0);
      totalsEl.innerHTML = `
        <div class="flex justify-between text-xs text-slate-600"><span>Subtotal (${totalQty} ${totalQty === 1 ? "item" : "items"})</span><span class="tabular-nums font-medium">${fmtINR(calc.subtotal)}</span></div>
        ${calc.totalDiscount > 0 ? `<div class="flex justify-between text-xs text-rose-600"><span>Discount (${posBillDiscountPct}%)</span><span class="tabular-nums font-semibold">− ${fmtINR(calc.totalDiscount)}</span></div>` : ""}
        <div class="flex justify-between text-xs text-slate-600"><span>Taxable Value</span><span class="tabular-nums">${fmtINR(calc.taxableTotal)}</span></div>
        ${calc.isIntra
          ? `<div class="flex justify-between text-xs text-emerald-700"><span>CGST (50%)</span><span class="tabular-nums">${fmtINR(calc.cgstTotal)}</span></div>
             <div class="flex justify-between text-xs text-emerald-700"><span>SGST (50%)</span><span class="tabular-nums">${fmtINR(calc.sgstTotal)}</span></div>`
          : `<div class="flex justify-between text-xs text-indigo-700"><span>IGST (Inter-State)</span><span class="tabular-nums">${fmtINR(calc.igstTotal)}</span></div>`}
        ${calc.roundOff !== 0 ? `<div class="flex justify-between text-[11px] text-slate-400"><span>Round Off</span><span class="tabular-nums">${calc.roundOff > 0 ? "+" : ""}${fmtINR(calc.roundOff)}</span></div>` : ""}
        <div class="flex justify-between items-baseline pt-2 border-t border-slate-200">
          <span class="text-sm font-bold text-slate-900">Grand Total</span>
          <span class="text-2xl font-extrabold tabular-nums text-slate-900">${fmtINR(calc.grandTotal)}</span>
        </div>`;
    }

    const disabled = !calc.lines.length;
    ["btn-pay-cash", "btn-pay-card", "btn-pay-upi"].forEach((id) => {
      const b = document.getElementById(id);
      if (b) b.disabled = disabled;
    });
  }

  // --- Camera Barcode/QR Scanner (html5-qrcode) ---
  async function startCameraScanner() {
    const modal = document.getElementById("pos-scan-modal");
    modal.classList.remove("hidden");
    const status = document.getElementById("pos-scan-status");
    if (typeof Html5Qrcode === "undefined") {
      status.textContent = "Camera scanner library unavailable — use USB scanner or SKU input.";
      return;
    }
    status.textContent = "Point camera at product barcode or QR code…";
    try {
      html5QrScanner = new Html5Qrcode("pos-qr-reader");
      await html5QrScanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 220, height: 140 } },
        (decodedText) => {
          addSkuToCart(decodedText, { incrementIfExists: true });
          status.textContent = `Scanned: ${decodedText}`;
          stopCameraScanner();
        },
        () => {}
      );
    } catch (err) {
      status.textContent = `Camera blocked/unavailable: ${err.message || err}. You can still scan with a USB barcode gun or type the SKU.`;
    }
  }

  async function stopCameraScanner() {
    const modal = document.getElementById("pos-scan-modal");
    if (modal) modal.classList.add("hidden");
    if (html5QrScanner) {
      try { await html5QrScanner.stop(); } catch {}
      try { html5QrScanner.clear(); } catch {}
      html5QrScanner = null;
    }
  }

  // --- Payment Modal (Cash / Card / UPI) ---
  function openPaymentModal(method) {
    const calc = computeCartTotals();
    if (!calc.lines.length) return showToast("Add at least one item to the cart.", true);
    posPaymentMethod = method;
    document.getElementById("pos-pay-modal").classList.remove("hidden");
    document.getElementById("pos-pay-title").textContent =
      method === "CASH" ? "Cash Payment" : method === "CARD" ? "Card Payment (Dummy Terminal)" : "UPI Payment (QR Scan)";
    document.getElementById("pos-pay-amount").textContent = fmtINR0(calc.grandTotal);

    const body = document.getElementById("pos-pay-body");
    const confirmBtn = document.getElementById("pos-pay-confirm");
    confirmBtn.disabled = false;

    if (method === "CASH") {
      const quickAmts = [calc.grandTotal, Math.ceil(calc.grandTotal / 500) * 500, Math.ceil(calc.grandTotal / 1000) * 1000, Math.ceil(calc.grandTotal / 2000) * 2000]
        .filter((v, i, a) => v >= calc.grandTotal && a.indexOf(v) === i)
        .slice(0, 4);
      body.innerHTML = `
        <div class="space-y-3">
          <div class="flex flex-wrap gap-2">
            ${quickAmts.map((amt, idx) => `<button type="button" data-cash-quick="${amt}" class="px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-slate-50 hover:bg-emerald-50 hover:border-emerald-300">${idx === 0 ? "Exact " : ""}${fmtINR0(amt)}</button>`).join("")}
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Cash Tendered (₹)</label>
            <input id="pos-cash-input" type="number" min="0" value="${calc.grandTotal}" class="w-full px-3.5 py-2.5 text-lg font-bold tabular-nums border border-slate-200 rounded-xl bg-slate-50" />
          </div>
          <div id="pos-change-box" class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex justify-between items-center text-sm font-bold text-emerald-800">
            <span>Change Due</span><span class="tabular-nums text-lg">₹0</span>
          </div>
        </div>`;
      confirmBtn.textContent = "Complete Cash Sale & Print Receipt";
      const inp = document.getElementById("pos-cash-input");
      const updateChange = () => {
        const tendered = Number(inp.value || 0);
        const diff = tendered - calc.grandTotal;
        const box = document.getElementById("pos-change-box");
        if (diff < 0) {
          box.className = "p-3 rounded-xl bg-rose-50 border border-rose-200 flex justify-between items-center text-sm font-bold text-rose-700";
          box.innerHTML = `<span>Short by</span><span class="tabular-nums text-lg">${fmtINR0(Math.abs(diff))}</span>`;
          confirmBtn.disabled = true;
        } else {
          box.className = "p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex justify-between items-center text-sm font-bold text-emerald-800";
          box.innerHTML = `<span>Change Due</span><span class="tabular-nums text-lg">${fmtINR0(diff)}</span>`;
          confirmBtn.disabled = false;
        }
      };
      inp.addEventListener("input", updateChange);
      body.querySelectorAll("[data-cash-quick]").forEach((b) =>
        b.addEventListener("click", () => {
          inp.value = b.dataset.cashQuick;
          updateChange();
        })
      );
      updateChange();
    } else if (method === "CARD") {
      body.innerHTML = `
        <div class="space-y-3">
          <div class="grid grid-cols-3 gap-2">
            ${["Visa", "Mastercard", "RuPay"].map((n) => `<button type="button" data-card-net="${n}" class="py-2 rounded-xl text-xs font-bold border ${posCardNetwork === n ? "bg-indigo-600 text-white border-indigo-600" : "bg-slate-50 text-slate-700 border-slate-200"}">${n}</button>`).join("")}
          </div>
          <div class="p-4 rounded-2xl bg-gradient-to-br from-slate-900 to-indigo-900 text-white space-y-4">
            <div class="flex justify-between text-[10px] uppercase tracking-widest text-indigo-200"><span>Demo POS Terminal</span><span id="pos-card-net-lbl">${esc(posCardNetwork)}</span></div>
            <div class="font-mono text-lg tracking-widest">•••• •••• •••• <span id="pos-card-last4-lbl">4242</span></div>
            <div class="text-[11px] text-slate-300">Tap, Insert, or Swipe — simulated approval</div>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Card Last 4 Digits (Dummy)</label>
            <input id="pos-card-last4" maxlength="4" value="4242" class="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-xl bg-slate-50" />
          </div>
        </div>`;
      confirmBtn.textContent = "Authorize Card Payment (Demo)";
      body.querySelectorAll("[data-card-net]").forEach((b) =>
        b.addEventListener("click", () => {
          posCardNetwork = b.dataset.cardNet;
          body.querySelectorAll("[data-card-net]").forEach((el) => {
            el.className = `py-2 rounded-xl text-xs font-bold border ${el.dataset.cardNet === posCardNetwork ? "bg-indigo-600 text-white border-indigo-600" : "bg-slate-50 text-slate-700 border-slate-200"}`;
          });
          document.getElementById("pos-card-net-lbl").textContent = posCardNetwork;
        })
      );
      document.getElementById("pos-card-last4").addEventListener("input", (e) => {
        document.getElementById("pos-card-last4-lbl").textContent = e.target.value.replace(/\D/g, "").slice(0, 4).padEnd(4, "•");
      });
    } else {
      const refHint = `UPI-${Date.now().toString().slice(-6)}`;
      const upiUri = `upi://pay?pa=${encodeURIComponent(posConfig.store.upiId)}&pn=${encodeURIComponent(posConfig.store.storeName)}&am=${calc.grandTotal}&cu=INR&tn=${encodeURIComponent(refHint)}`;
      body.innerHTML = `
        <div class="space-y-3 text-center">
          <div class="inline-flex items-center justify-center p-3 bg-white rounded-2xl border-2 border-slate-200 shadow-inner">
            <div id="pos-upi-qr"></div>
          </div>
          <div class="text-xs text-slate-600">Pay to <strong class="font-mono text-slate-900">${esc(posConfig.store.upiId)}</strong> via GPay / PhonePe / Paytm</div>
          <div class="text-left">
            <label class="block text-xs font-semibold text-slate-600 mb-1">Mock UTR / Reference ID</label>
            <input id="pos-upi-utr" value="${refHint}" class="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-xl bg-slate-50" />
          </div>
        </div>`;
      confirmBtn.textContent = "Confirm UPI Payment Received";
      if (typeof QRCode !== "undefined") {
        new QRCode(document.getElementById("pos-upi-qr"), {
          text: upiUri,
          width: 156,
          height: 156,
          colorDark: "#0f172a",
          colorLight: "#ffffff",
        });
      } else {
        document.getElementById("pos-upi-qr").innerHTML = `<div class="p-6 text-xs text-slate-400 font-mono">${esc(posConfig.store.upiId)}<br/>₹${calc.grandTotal}</div>`;
      }
    }
  }

  async function submitCheckout() {
    const confirmBtn = document.getElementById("pos-pay-confirm");
    const calc = computeCartTotals();
    if (!calc.lines.length) return;

    confirmBtn.disabled = true;
    const origText = confirmBtn.textContent;
    confirmBtn.textContent = posPaymentMethod === "CARD" ? "Authorizing terminal…" : "Processing sale & updating Oracle DB…";

    const payload = {
      items: posCart.map((c) => ({ sku: c.sku, qty: c.qty, discountPct: c.discountPct || 0 })),
      placeOfSupply: posPlaceOfSupply,
      billDiscountPct: posBillDiscountPct,
      customerName: document.getElementById("pos-cust-name")?.value.trim() || "Walk-in Customer",
      customerPhone: document.getElementById("pos-cust-phone")?.value.trim() || "",
      customerGstin: document.getElementById("pos-cust-gstin")?.value.trim() || "",
      paymentMethod: posPaymentMethod,
      cashier: window.currentUser?.name || "Store Associate",
      paymentMeta: {},
    };

    if (posPaymentMethod === "CASH") {
      payload.cashTendered = Number(document.getElementById("pos-cash-input")?.value || calc.grandTotal);
    } else if (posPaymentMethod === "CARD") {
      const last4 = (document.getElementById("pos-card-last4")?.value || "4242").replace(/\D/g, "").slice(0, 4) || "4242";
      payload.paymentMeta = { detail: `${posCardNetwork} ending ${last4}` };
      await new Promise((r) => setTimeout(r, 850));
    } else {
      const utr = document.getElementById("pos-upi-utr")?.value.trim() || `UPI-${Date.now().toString().slice(-6)}`;
      payload.paymentMeta = { ref: utr, detail: `UPI Ref ${utr}` };
    }

    try {
      const r = await fetch("/api/pos/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "Checkout failed");

      document.getElementById("pos-pay-modal").classList.add("hidden");
      posLastSale = data.sale;
      posCart = [];
      posBillDiscountPct = 0;
      const discInp = document.getElementById("pos-discount-input");
      if (discInp) discInp.value = "0";
      playBeep(1174, 0.14);

      renderReceiptModal(data.sale, data.notifyResults, data.receiptPdfUrl);
      showToast(`Sale ${data.sale.invoiceNo} complete! Slack: ${data.notifyResults?.slack || "skipped"}`);

      // Refresh live Oracle stock everywhere
      await window.initPosTerminal();
      if (typeof window.refreshData === "function") await window.refreshData();
    } catch (err) {
      showToast("Checkout error: " + err.message, true);
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = origText;
    }
  }

  function renderReceiptModal(sale, notifyResults = {}, receiptPdfUrl = "") {
    const isIntra = sale.taxMode === "INTRA_STATE";
    const pdfHref = receiptPdfUrl || `/api/pos/sales/${encodeURIComponent(sale.invoiceNo)}/pdf`;
    const slackLabel =
      notifyResults?.slack === "sent_with_pdf"
        ? "Slack: PDF Receipt Attached ✓"
        : notifyResults?.slack === "sent_with_links"
          ? "Slack: Alert Sent with Dashboard & PDF Links ✓"
          : `Slack: ${notifyResults?.slack || "skipped"}`;

    const lowNotice = (sale.lowStockTriggered || []).length
      ? `<div class="no-print mt-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[10.5px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span><strong>Internal Note (not printed):</strong> Low stock — ${sale.lowStockTriggered.map((x) => `${esc(x.sku)} (${x.qtyAfter} left)`).join(", ")}</span>
          <button type="button" id="btn-pos-draft-low-po" class="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold shrink-0">Draft PO</button>
        </div>`
      : "";

    document.getElementById("pos-receipt-content").innerHTML = `
      <div id="printable-receipt" class="bg-white text-slate-900 p-5 rounded-xl border border-slate-200 font-sans text-xs space-y-3">
        <div class="text-center border-b border-dashed border-slate-300 pb-3">
          <div class="text-[10px] font-bold uppercase tracking-widest text-indigo-600">Tax Invoice · GST Receipt</div>
          <div class="text-lg font-extrabold mt-0.5">${esc(posConfig.store.storeName)}</div>
          <div class="text-[11px] text-slate-500">${esc(posConfig.store.storeAddress)}</div>
          <div class="text-[10px] font-mono text-slate-600 mt-0.5">GSTIN: ${esc(posConfig.store.storeGstin)} · Ph: ${esc(posConfig.store.storePhone)}</div>
        </div>
        <div class="flex justify-between gap-3 text-[11px] text-slate-600 border-b border-dashed border-slate-300 pb-2">
          <div>
            <div><strong>Invoice:</strong> <span class="font-mono">${esc(sale.invoiceNo)}</span></div>
            <div><strong>Customer:</strong> ${esc(sale.customerName)}</div>
            ${sale.customerPhone ? `<div><strong>Phone:</strong> ${esc(sale.customerPhone)}</div>` : ""}
            ${sale.customerGstin ? `<div><strong>GSTIN:</strong> <span class="font-mono">${esc(sale.customerGstin)}</span></div>` : ""}
          </div>
          <div class="text-right shrink-0">
            <div>${esc(new Date(sale.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))}</div>
            <div><strong>POS:</strong> ${esc(sale.placeOfSupply)} (${esc(sale.placeOfSupplyCode)})</div>
            <div class="font-bold ${isIntra ? "text-emerald-700" : "text-indigo-700"}">${isIntra ? "CGST + SGST" : "IGST"}</div>
          </div>
        </div>
        <table class="w-full text-[11px] border-collapse">
          <thead class="border-b border-slate-300 text-slate-500">
            <tr>
              <th class="text-left py-1.5 pr-2">Item</th>
              <th class="text-center py-1.5 px-2 w-10">Qty</th>
              <th class="text-right py-1.5 px-2 w-12">GST</th>
              <th class="text-right py-1.5 pl-2 w-24">Total</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${(sale.items || []).map((it) => `
              <tr>
                <td class="py-1.5 pr-2">
                  <div class="font-semibold text-slate-900 leading-snug">${esc(it.name)}</div>
                  <div class="text-[9.5px] text-slate-400 font-mono">${esc(it.sku)} · HSN ${esc(it.hsn)} · @${fmtINR0(it.unit_price)}</div>
                </td>
                <td class="text-center px-2 tabular-nums align-top pt-1.5">${it.qty}</td>
                <td class="text-right px-2 tabular-nums align-top pt-1.5">${it.gstRate}%</td>
                <td class="text-right pl-2 font-semibold tabular-nums align-top pt-1.5 whitespace-nowrap">${fmtINR(it.lineTotal)}</td>
              </tr>`).join("")}
          </tbody>
        </table>
        <div class="border-t border-dashed border-slate-300 pt-2 space-y-1 text-[11px]">
          <div class="flex justify-between text-slate-600"><span>Subtotal</span><span class="tabular-nums">${fmtINR(sale.subtotal)}</span></div>
          ${sale.totalDiscount > 0 ? `<div class="flex justify-between text-rose-600"><span>Discount</span><span class="tabular-nums">− ${fmtINR(sale.totalDiscount)}</span></div>` : ""}
          <div class="flex justify-between text-slate-600"><span>Taxable Value</span><span class="tabular-nums">${fmtINR(sale.taxableTotal)}</span></div>
          ${isIntra
            ? `<div class="flex justify-between text-slate-600"><span>CGST</span><span class="tabular-nums">${fmtINR(sale.cgstTotal)}</span></div>
               <div class="flex justify-between text-slate-600"><span>SGST</span><span class="tabular-nums">${fmtINR(sale.sgstTotal)}</span></div>`
            : `<div class="flex justify-between text-slate-600"><span>IGST</span><span class="tabular-nums">${fmtINR(sale.igstTotal)}</span></div>`}
          ${sale.roundOff ? `<div class="flex justify-between text-slate-400"><span>Round Off</span><span class="tabular-nums">${sale.roundOff > 0 ? "+" : ""}${fmtINR(sale.roundOff)}</span></div>` : ""}
          <div class="flex justify-between text-sm font-extrabold pt-1.5 border-t border-slate-900">
            <span>GRAND TOTAL</span><span class="tabular-nums">${fmtINR(sale.grandTotal)}</span>
          </div>
        </div>
        <div class="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] flex justify-between items-center">
          <div>
            <div class="font-bold text-emerald-800">PAID via ${esc(sale.paymentMethod)}</div>
            <div class="font-mono text-[10px] text-emerald-700">${esc(sale.paymentRef)}</div>
          </div>
          ${sale.paymentMethod === "CASH" ? `<div class="text-right text-[10px] text-emerald-800">Tendered: ${fmtINR0(sale.cashTendered)}<br/>Change: ${fmtINR0(sale.changeDue)}</div>` : ""}
        </div>
        <div class="text-center text-[10px] text-slate-400 pt-1">Thank you for shopping with ${esc(posConfig.store.storeName)}!</div>
      </div>
      ${lowNotice}
      <div class="no-print mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span class="px-2.5 py-1 rounded-full font-semibold ${notifyResults?.slack?.startsWith("sent") ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}">${esc(slackLabel)}</span>
        <span class="text-slate-400">Stock synced ✓</span>
      </div>`;

    document.getElementById("pos-receipt-pdf-link").href = pdfHref;
    document.getElementById("btn-pos-draft-low-po")?.addEventListener("click", () => {
      document.getElementById("pos-receipt-modal").classList.add("hidden");
      if (typeof window.openPoModal === "function") window.openPoModal(sale.lowStockTriggered);
    });
    document.getElementById("pos-receipt-modal").classList.remove("hidden");
  }

  function openRecentSalesModal() {
    const body = document.getElementById("pos-sales-list");
    if (!posSales.length) {
      body.innerHTML = `<div class="text-center py-8 text-xs text-slate-400">No POS sales recorded yet.</div>`;
    } else {
      body.innerHTML = posSales
        .slice(0, 30)
        .map((s) => `
          <div class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div class="font-mono font-bold text-slate-900">${esc(s.invoiceNo)} <span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px]">${esc(s.paymentMethod)}</span></div>
              <div class="text-slate-500 text-[11px]">${esc(s.customerName)} · ${esc(s.placeOfSupply)} · ${esc(new Date(s.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))}</div>
            </div>
            <div class="flex items-center gap-2">
              <span class="font-extrabold tabular-nums text-sm">${fmtINR0(s.grandTotal)}</span>
              <button type="button" data-view-sale="${esc(s.invoiceNo)}" class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-semibold hover:bg-slate-100">View</button>
              <a href="/api/pos/sales/${encodeURIComponent(s.invoiceNo)}/pdf" class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800">PDF</a>
            </div>
          </div>`)
        .join("");
    }
    document.getElementById("pos-sales-modal").classList.remove("hidden");
  }

  // Bind all POS event listeners once DOM is ready
  window.bindPosEvents = function () {
    const search = document.getElementById("pos-search");
    if (search) search.addEventListener("input", renderPosCatalog);

    const scanInp = document.getElementById("pos-scan-input");
    if (scanInp) {
      scanInp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const val = scanInp.value.trim();
          scanInp.value = "";
          addSkuToCart(val, { incrementIfExists: true });
        }
      });
    }

    document.getElementById("pos-cat-pills")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pos-cat]");
      if (!btn) return;
      posCategory = btn.dataset.posCat;
      renderPosCategories();
      renderPosCatalog();
    });

    document.getElementById("pos-catalog")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pos-add]");
      if (btn) addSkuToCart(btn.dataset.posAdd);
    });

    document.getElementById("pos-cart-items")?.addEventListener("click", (e) => {
      const inc = e.target.closest("[data-cart-inc]");
      const dec = e.target.closest("[data-cart-dec]");
      const rm = e.target.closest("[data-cart-rm]");
      if (inc) changeCartQty(inc.dataset.cartInc, 1);
      else if (dec) changeCartQty(dec.dataset.cartDec, -1);
      else if (rm) {
        posCart = posCart.filter((c) => c.sku !== rm.dataset.cartRm);
        renderPosCatalog();
        renderPosCart();
      }
    });

    document.getElementById("pos-state-select")?.addEventListener("change", (e) => {
      posPlaceOfSupply = e.target.value;
      renderPosCart();
    });

    document.getElementById("pos-discount-input")?.addEventListener("input", (e) => {
      posBillDiscountPct = Math.min(Math.max(Number(e.target.value || 0), 0), 50);
      renderPosCart();
    });

    document.getElementById("pos-clear-cart")?.addEventListener("click", () => {
      posCart = [];
      posBillDiscountPct = 0;
      const d = document.getElementById("pos-discount-input");
      if (d) d.value = "0";
      renderPosCatalog();
      renderPosCart();
    });

    document.getElementById("btn-pos-camera-scan")?.addEventListener("click", startCameraScanner);
    document.getElementById("btn-pos-scan-close")?.addEventListener("click", stopCameraScanner);
    document.getElementById("btn-pos-recent")?.addEventListener("click", openRecentSalesModal);
    document.getElementById("btn-pos-sales-close")?.addEventListener("click", () => {
      document.getElementById("pos-sales-modal").classList.add("hidden");
    });
    document.getElementById("pos-sales-list")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-view-sale]");
      if (!btn) return;
      const found = posSales.find((s) => s.invoiceNo === btn.dataset.viewSale);
      if (found) {
        document.getElementById("pos-sales-modal").classList.add("hidden");
        renderReceiptModal(found, { slack: "reprint" });
      }
    });

    document.getElementById("btn-pos-sound")?.addEventListener("click", (e) => {
      posSoundEnabled = !posSoundEnabled;
      e.currentTarget.textContent = posSoundEnabled ? "🔊 Sound On" : "🔇 Muted";
    });

    document.getElementById("btn-pay-cash")?.addEventListener("click", () => openPaymentModal("CASH"));
    document.getElementById("btn-pay-card")?.addEventListener("click", () => openPaymentModal("CARD"));
    document.getElementById("btn-pay-upi")?.addEventListener("click", () => openPaymentModal("UPI"));
    document.getElementById("pos-pay-cancel")?.addEventListener("click", () => {
      document.getElementById("pos-pay-modal").classList.add("hidden");
    });
    document.getElementById("pos-pay-confirm")?.addEventListener("click", submitCheckout);

    document.getElementById("btn-pos-receipt-print")?.addEventListener("click", () => {
      document.body.classList.add("printing-receipt");
      window.print();
      setTimeout(() => document.body.classList.remove("printing-receipt"), 500);
    });
    document.getElementById("btn-pos-receipt-new")?.addEventListener("click", () => {
      document.getElementById("pos-receipt-modal").classList.add("hidden");
      const nameEl = document.getElementById("pos-cust-name");
      const phoneEl = document.getElementById("pos-cust-phone");
      const gstEl = document.getElementById("pos-cust-gstin");
      if (nameEl) nameEl.value = "";
      if (phoneEl) phoneEl.value = "";
      if (gstEl) gstEl.value = "";
      document.getElementById("pos-scan-input")?.focus();
    });
  };
})();
