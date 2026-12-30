// StoreFlow AI — Phase 3 Operational Workflows (Invoices & Payments, Auto-Reorder POs, Slide-Over Drawers, Drag-Drop, Notifications)
(function () {
  let opsInvoices = [];
  let opsPos = [];
  let opsNotifications = [];
  let invTabFilter = "ALL";
  let poDraftItems = [];
  let activeApprovalToken = null;

  const esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

  const fmtINR = (n) => {
    const num = Number(n || 0);
    return `${num < 0 ? "−" : ""}₹${Math.abs(num).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  };

  const showToast = (msg, err = false) => {
    if (typeof window.toast === "function") window.toast(msg, err);
  };

  // --- Notifications Bell & Drawer (#8) ---
  window.refreshNotifications = async function () {
    const role = window.currentUser?.role || "associate";
    try {
      const r = await fetch(`/api/notifications?role=${encodeURIComponent(role)}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      opsNotifications = Array.isArray(d.items) ? d.items : [];
      const unread = Number(d.unreadCount || 0);
      const badge = document.getElementById("notif-badge");
      if (badge) {
        badge.textContent = unread > 99 ? "99+" : String(unread);
        badge.classList.toggle("hidden", unread === 0);
      }
      renderNotificationsList();
    } catch {}
  };

  function renderNotificationsList() {
    const list = document.getElementById("notif-list");
    if (!list) return;
    if (!opsNotifications.length) {
      list.innerHTML = `<div class="py-10 text-center text-xs text-slate-400">No notifications yet.</div>`;
      return;
    }
    const typeStyle = (t) => {
      if (t === "LOW_STOCK" || t === "REJECTED") return "bg-rose-100 text-rose-700";
      if (t === "APPROVED" || t === "POS_SALE") return "bg-emerald-100 text-emerald-700";
      return "bg-indigo-100 text-indigo-700";
    };
    list.innerHTML = opsNotifications
      .slice(0, 40)
      .map((n) => `
        <button type="button" data-notif-jump="${esc(n.linkTab || "hub")}"
          class="w-full text-left p-3 rounded-xl border ${n.isRead ? "bg-white border-slate-100" : "bg-indigo-50/50 border-indigo-200"} hover:border-indigo-300 transition space-y-1">
          <div class="flex items-center justify-between gap-2">
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${typeStyle(n.type)}">${esc(n.type || "INFO")}</span>
            <span class="text-[10px] text-slate-400">${esc(new Date(n.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }))}</span>
          </div>
          <div class="text-xs font-bold text-slate-900">${esc(n.title)}</div>
          <div class="text-[11px] text-slate-600 leading-snug">${esc(n.message)}</div>
        </button>`)
      .join("");
  }

  // --- Invoices & Payments Tab (#3) ---
  window.loadInvoicesTab = async function () {
    const tbody = document.getElementById("invoices-tab-tbody");
    if (tbody && !opsInvoices.length) {
      tbody.innerHTML = Array.from({ length: 4 }, () => `<tr><td colspan="6" class="px-4 py-3"><div class="sf-skeleton h-6 w-full"></div></td></tr>`).join("");
    }
    if (typeof window.startTopProgress === "function") window.startTopProgress();
    try {
      const [invRes, poRes] = await Promise.all([
        fetch("/api/invoices", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/purchase-orders", { cache: "no-store" }).then((r) => r.json()),
      ]);
      opsInvoices = Array.isArray(invRes.items) ? invRes.items : [];
      opsPos = Array.isArray(poRes.items) ? poRes.items : [];
      renderInvoicesView();
      renderPurchaseOrdersList();
    } catch (err) {
      showToast("Failed to load invoices: " + err.message, true);
    } finally {
      if (typeof window.endTopProgress === "function") window.endTopProgress();
    }
  };

  function getDaysDiff(dueDate) {
    if (!dueDate) return null;
    const dStr = String(dueDate).slice(0, 10);
    const dueMs = new Date(`${dStr}T00:00:00`).getTime();
    if (Number.isNaN(dueMs)) return null;
    const todayMs = new Date().setHours(0, 0, 0, 0);
    return Math.round((dueMs - todayMs) / 86400000);
  }

  function renderInvoicesView() {
    const overdue = opsInvoices.filter((i) => {
      const st = String(i.status || "").toUpperCase();
      const dd = getDaysDiff(i.due_date);
      return st === "OVERDUE" || (st !== "PAID" && dd !== null && dd < 0);
    });
    const pending = opsInvoices.filter((i) => String(i.status || "").toUpperCase() === "PENDING" && !overdue.includes(i));
    const paid = opsInvoices.filter((i) => String(i.status || "").toUpperCase() === "PAID");

    const sum = (arr) => arr.reduce((s, i) => s + Number(i.total_amount || 0), 0);
    const kpiBox = document.getElementById("inv-tab-kpis");
    if (kpiBox) {
      kpiBox.innerHTML = `
        <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm"><div class="text-xs font-semibold text-slate-500">Total Invoices</div><div class="text-2xl font-bold tabular-nums mt-1">${opsInvoices.length}</div><div class="text-[11px] text-slate-400">${fmtINR(sum(opsInvoices))}</div></div>
        <div class="bg-rose-50/50 rounded-2xl border border-rose-200 p-4 shadow-sm"><div class="text-xs font-semibold text-rose-700">Overdue</div><div class="text-2xl font-bold tabular-nums text-rose-700 mt-1">${overdue.length}</div><div class="text-[11px] text-rose-600">${fmtINR(sum(overdue))} exposure</div></div>
        <div class="bg-amber-50/50 rounded-2xl border border-amber-200 p-4 shadow-sm"><div class="text-xs font-semibold text-amber-700">Pending</div><div class="text-2xl font-bold tabular-nums text-amber-700 mt-1">${pending.length}</div><div class="text-[11px] text-amber-600">${fmtINR(sum(pending))} upcoming</div></div>
        <div class="bg-emerald-50/50 rounded-2xl border border-emerald-200 p-4 shadow-sm"><div class="text-xs font-semibold text-emerald-700">Paid</div><div class="text-2xl font-bold tabular-nums text-emerald-700 mt-1">${paid.length}</div><div class="text-[11px] text-emerald-600">${fmtINR(sum(paid))} settled</div></div>`;
    }

    const q = (document.getElementById("inv-tab-search")?.value || "").trim().toLowerCase();
    const rows = opsInvoices.filter((i) => {
      const st = String(i.status || "PENDING").toUpperCase();
      const isOver = overdue.includes(i);
      if (invTabFilter === "OVERDUE" && !isOver) return false;
      if (invTabFilter === "PENDING" && (st !== "PENDING" || isOver)) return false;
      if (invTabFilter === "PAID" && st !== "PAID") return false;
      if (q && !`${i.invoice_no} ${i.vendor} ${i.status}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = document.getElementById("invoices-tab-tbody");
    if (!tbody) return;
    tbody.innerHTML = rows.length
      ? rows.map((i) => {
          const st = String(i.status || "PENDING").toUpperCase();
          const dd = getDaysDiff(i.due_date);
          const isOver = st === "OVERDUE" || (st !== "PAID" && dd !== null && dd < 0);
          const ageBadge = st === "PAID"
            ? `<span class="text-emerald-600 text-[10px] font-semibold">Settled</span>`
            : dd === null
              ? `<span class="text-slate-400 text-[10px]">—</span>`
              : dd < 0
                ? `<span class="text-rose-600 text-[10px] font-bold">${Math.abs(dd)}d overdue</span>`
                : dd === 0
                  ? `<span class="text-amber-700 text-[10px] font-bold">Due today</span>`
                  : `<span class="text-slate-500 text-[10px]">In ${dd}d</span>`;

          return `
            <tr class="hover:bg-slate-50">
              <td class="px-4 py-3 font-mono text-xs font-bold">${esc(i.invoice_no)}</td>
              <td class="px-4 py-3 font-medium text-xs">${esc(i.vendor)}</td>
              <td class="px-4 py-3 text-right font-bold tabular-nums text-xs">${fmtINR(i.total_amount)}</td>
              <td class="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">${esc(String(i.due_date || "").slice(0, 10) || "—")}<div>${ageBadge}</div></td>
              <td class="px-4 py-3"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${st === "PAID" ? "bg-emerald-100 text-emerald-700" : isOver ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800"}">${esc(isOver && st !== "OVERDUE" ? "OVERDUE" : st)}</span></td>
              <td class="px-4 py-3 text-right whitespace-nowrap">
                ${st !== "PAID"
                  ? `<button type="button" data-mark-paid="${esc(i.id)}" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold">Mark Paid</button>`
                  : `<span class="text-[11px] text-slate-400">✓ Completed</span>`}
              </td>
            </tr>`;
        }).join("")
      : `<tr><td colspan="6" class="px-4 py-8 text-center text-xs text-slate-400">No invoices match your filter.</td></tr>`;
  }

  function renderPurchaseOrdersList() {
    const box = document.getElementById("po-history-list");
    if (!box) return;
    if (!opsPos.length) {
      box.innerHTML = `<div class="text-xs text-slate-400 py-4 text-center">No Purchase Orders drafted yet. Click <strong>Draft PO</strong> on any low-stock item or above.</div>`;
      return;
    }
    box.innerHTML = opsPos.slice(0, 20).map((po) => `
      <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div>
          <span class="font-mono font-bold text-slate-900">${esc(po.poNo)}</span>
          <span class="ml-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold ${po.status === "APPROVED" ? "bg-emerald-100 text-emerald-700" : po.status === "REJECTED" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800"}">${esc(po.status || "PENDING")}</span>
          <div class="text-[11px] text-slate-500 mt-0.5">${esc(po.vendor)} · ${(po.items || []).length} SKU(s) · By ${esc(po.createdBy || "Manager")}</div>
        </div>
        <div class="flex items-center gap-2">
          <span class="font-extrabold tabular-nums">${fmtINR(po.totalAmount)}</span>
          <a href="/api/purchase-orders/${encodeURIComponent(po.poNo)}/pdf" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold">PDF</a>
        </div>
      </div>`).join("");
  }

  // --- One-Click Auto-Reorder Purchase Order Modal (#1) ---
  window.openPoModal = function (presetItems = null) {
    const allInv = typeof window.getInventoryList === "function" ? window.getInventoryList() : [];
    if (Array.isArray(presetItems) && presetItems.length) {
      poDraftItems = presetItems.map((p) => {
        const inv = allInv.find((x) => String(x.sku).toUpperCase() === String(p.sku).toUpperCase());
        const reorder = Number(inv?.reorder_level ?? p.reorderLevel ?? 10);
        const cur = Number(inv?.qty ?? p.qtyAfter ?? 0);
        const sugQty = Math.max(5, Number(p.qty || Math.max(reorder * 2 - cur, 10)));
        return {
          sku: String(p.sku).toUpperCase(),
          name: p.name || inv?.name || p.sku,
          qty: sugQty,
          unitCost: Number(p.unitCost ?? inv?.unit_price ?? 0),
        };
      });
    } else {
      // Auto-select all below-reorder SKUs
      const low = allInv.filter((i) => Number(i.qty || 0) < Number(i.reorder_level || 10));
      poDraftItems = low.map((i) => ({
        sku: i.sku,
        name: i.name,
        qty: Math.max(5, Number(i.reorder_level || 10) * 2 - Number(i.qty || 0)),
        unitCost: Number(i.unit_price || 0),
      }));
    }
    renderPoDraftRows();
    document.getElementById("po-modal").classList.remove("hidden");
  };

  function renderPoDraftRows() {
    const box = document.getElementById("po-draft-rows");
    if (!box) return;
    if (!poDraftItems.length) {
      box.innerHTML = `<div class="p-4 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">All SKUs are healthy! No low-stock items to reorder right now.</div>`;
    } else {
      box.innerHTML = poDraftItems.map((it, idx) => `
        <div class="grid grid-cols-12 gap-2 items-center p-2 rounded-xl bg-slate-50 border border-slate-200 text-xs">
          <div class="col-span-5 min-w-0">
            <div class="font-mono font-bold text-[10px] text-slate-400">${esc(it.sku)}</div>
            <div class="font-semibold text-slate-900 truncate">${esc(it.name)}</div>
          </div>
          <div class="col-span-2">
            <label class="block text-[9px] text-slate-400">Qty</label>
            <input type="number" min="1" data-po-qty="${idx}" value="${it.qty}" class="w-full px-1.5 py-1 rounded border border-slate-200 bg-white text-xs font-bold tabular-nums" />
          </div>
          <div class="col-span-3">
            <label class="block text-[9px] text-slate-400">Rate (₹)</label>
            <input type="number" min="0" data-po-cost="${idx}" value="${it.unitCost}" class="w-full px-1.5 py-1 rounded border border-slate-200 bg-white text-xs font-bold tabular-nums" />
          </div>
          <div class="col-span-2 text-right">
            <button type="button" data-po-rm="${idx}" class="text-[11px] font-semibold text-rose-500 hover:text-rose-700">Remove</button>
          </div>
        </div>`).join("");
    }
    const total = poDraftItems.reduce((s, i) => s + Number(i.qty || 0) * Number(i.unitCost || 0), 0);
    const totalEl = document.getElementById("po-draft-total");
    if (totalEl) totalEl.textContent = fmtINR(total);
    const submitBtn = document.getElementById("po-submit-btn");
    if (submitBtn) submitBtn.disabled = !poDraftItems.length;
  }

  // --- Slide-Over SKU Detail Drawer (UI #4) ---
  window.openSkuDrawer = function (sku) {
    const inv = typeof window.getInventoryList === "function" ? window.getInventoryList() : [];
    const reqs = typeof window.getRequestsList === "function" ? window.getRequestsList() : [];
    const item = inv.find((i) => String(i.sku).toUpperCase() === String(sku).toUpperCase());
    if (!item) return;

    const qty = Number(item.qty || 0);
    const reorder = Math.max(1, Number(item.reorder_level || 10));
    const pct = Math.min(100, Math.round((qty / (reorder * 2)) * 100));
    const healthColor = qty === 0 ? "bg-rose-500" : qty < reorder ? "bg-amber-500" : "bg-emerald-500";
    const healthLabel = qty === 0 ? "Out of Stock" : qty < reorder ? "Below Reorder Level" : "Healthy Stock";
    const imgSrc = window.getProductImageSrc ? window.getProductImageSrc(item) : "";
    const linkedReqs = reqs.filter((r) => String(r.title || "").includes(item.sku) || String(r.payload_json || "").includes(item.sku)).slice(0, 5);

    document.getElementById("sku-drawer-body").innerHTML = `
      <div class="flex items-center gap-4">
        <img src="${imgSrc}" alt="${esc(item.name)}" class="w-20 h-20 rounded-2xl border border-slate-200 bg-slate-50 shrink-0" />
        <div class="min-w-0">
          <div class="font-mono text-xs font-bold text-indigo-600">${esc(item.sku)}</div>
          <h3 class="text-base font-extrabold text-slate-900 leading-tight">${esc(item.name)}</h3>
          <span class="inline-block mt-1 px-2 py-0.5 rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600">${esc(item.category || "General")}</span>
        </div>
      </div>

      <div class="grid grid-cols-3 gap-2.5">
        <div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><div class="text-[10px] font-bold text-slate-400 uppercase">Stock</div><div class="text-lg font-extrabold tabular-nums">${qty}</div></div>
        <div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><div class="text-[10px] font-bold text-slate-400 uppercase">Reorder</div><div class="text-lg font-extrabold tabular-nums">${item.reorder_level}</div></div>
        <div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><div class="text-[10px] font-bold text-slate-400 uppercase">Unit Price</div><div class="text-base font-extrabold tabular-nums">${fmtINR(item.unit_price)}</div></div>
      </div>

      <div class="p-3.5 rounded-xl border border-slate-200 space-y-2">
        <div class="flex justify-between items-center text-xs"><span class="font-bold text-slate-700">Stock Health</span><span class="font-bold ${qty === 0 ? "text-rose-600" : qty < reorder ? "text-amber-700" : "text-emerald-700"}">${healthLabel}</span></div>
        <div class="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden"><div class="h-full ${healthColor} rounded-full transition-all" style="width:${pct}%"></div></div>
        <div class="text-[11px] text-slate-500">Total Stock Value: <strong>${fmtINR(qty * Number(item.unit_price || 0))}</strong></div>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <button type="button" data-drw-act="restock" data-sku="${esc(item.sku)}" class="py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold">+15 Restock Req</button>
        <button type="button" data-drw-act="po" data-sku="${esc(item.sku)}" class="py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold">Draft Vendor PO</button>
        <button type="button" data-drw-act="edit" data-sku="${esc(item.sku)}" class="py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold">Edit SKU</button>
        <button type="button" data-drw-act="delete" data-sku="${esc(item.sku)}" class="py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold">Delete SKU</button>
      </div>

      <div class="space-y-2">
        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-400">Recent Requests for ${esc(item.sku)}</h4>
        ${linkedReqs.length ? linkedReqs.map((r) => `
          <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
            <div class="flex justify-between gap-2"><span class="font-mono font-bold text-slate-500">APR-${esc(r.id)}</span><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${String(r.status).toUpperCase() === "APPROVED" ? "bg-emerald-100 text-emerald-700" : String(r.status).toUpperCase() === "REJECTED" ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-800"}">${esc(r.status)}</span></div>
            <div class="font-semibold text-slate-800 mt-0.5">${esc(r.title)}</div>
          </div>`).join("") : `<div class="text-xs text-slate-400 py-3">No recent approval requests linked to this SKU.</div>`}
      </div>`;

    document.getElementById("sku-drawer").classList.remove("hidden");
  };

  // --- Slide-Over Approval Review Drawer with Rejection Reason (UI #4 + #8) ---
  window.openApprovalDrawer = function (token) {
    const reqs = typeof window.getRequestsList === "function" ? window.getRequestsList() : [];
    const r = reqs.find((x) => x.token === token);
    if (!r) return;
    activeApprovalToken = token;

    let lines = [];
    try {
      const p = JSON.parse(r.payload_json || "{}");
      if (p.markInvoicePaid) lines.push(`Mark Invoice ${p.markInvoicePaid.invoiceNo} (${p.markInvoicePaid.vendor}) as PAID`);
      if (p.poNo) lines.push(`Approve Purchase Order ${p.poNo}`);
      for (const a of p.actions || []) lines.push(`${a.type} ${a.sku || ""} ${a.qty !== undefined ? `qty=${a.qty}` : ""} ${a.delta !== undefined ? `delta=${a.delta}` : ""}`);
      for (const c of p.changes || []) lines.push(`STOCK ${c.sku}: ${Number(c.delta) > 0 ? "+" : ""}${c.delta} units${c.exists === false ? " (NEW SKU)" : ""}`);
      if (p.invoice?.invoiceNo) lines.push(`Invoice ${p.invoice.invoiceNo} · ${p.invoice.vendor} · ${fmtINR(p.invoice.total)}`);
    } catch {}

    document.getElementById("apr-drawer-body").innerHTML = `
      <div class="space-y-1">
        <span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-mono text-[11px] font-bold">APR-${esc(r.id)} · PENDING</span>
        <h3 class="text-lg font-extrabold text-slate-900">${esc(r.title)}</h3>
        <p class="text-xs text-slate-500">Requested by <strong>${esc(r.requested_by || "Associate")}</strong> · Value: <strong>${fmtINR(r.amount)}</strong></p>
      </div>
      <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
        <div class="text-[10px] font-bold uppercase text-slate-400">Changes Included</div>
        <ul class="text-xs font-mono text-slate-800 space-y-1 list-disc pl-4">${(lines.length ? lines : [r.title]).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
      </div>
      <div>
        <label class="block text-xs font-semibold text-slate-600 mb-1">Rejection Reason (shown to Associate if rejected)</label>
        <textarea id="apr-reject-reason" rows="2" placeholder="e.g. Price exceeds approved budget, verify vendor invoice first..."
          class="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"></textarea>
      </div>
      <div class="flex gap-2 pt-2">
        <button type="button" id="apr-drw-approve" class="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">Approve &amp; Execute</button>
        <button type="button" id="apr-drw-reject" class="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold">Reject Request</button>
      </div>`;

    document.getElementById("apr-drw-approve").addEventListener("click", () => {
      document.getElementById("apr-drawer").classList.add("hidden");
      if (typeof window.decide === "function") window.decide(activeApprovalToken, "approve");
    });
    document.getElementById("apr-drw-reject").addEventListener("click", () => {
      const reason = document.getElementById("apr-reject-reason").value.trim();
      document.getElementById("apr-drawer").classList.add("hidden");
      if (typeof window.decide === "function") window.decide(activeApprovalToken, "reject", reason);
    });

    document.getElementById("apr-drawer").classList.remove("hidden");
  };

  // --- Drag-and-Drop Upload Zones (UI #5) ---
  function wireDropzone(zoneId, inputId, labelId) {
    const zone = document.getElementById(zoneId);
    const input = document.getElementById(inputId);
    const label = document.getElementById(labelId);
    if (!zone || !input) return;

    const updateLabel = () => {
      const f = input.files?.[0];
      if (!label) return;
      label.textContent = f ? `Selected: ${f.name} (${(f.size / 1024).toFixed(1)} KB)` : label.dataset.default || "Drop file here or click to browse";
    };

    zone.addEventListener("click", () => input.click());
    input.addEventListener("change", updateLabel);
    ["dragenter", "dragover"].forEach((ev) =>
      zone.addEventListener(ev, (e) => {
        e.preventDefault();
        zone.classList.add("border-indigo-500", "bg-indigo-50/70");
      })
    );
    ["dragleave", "drop"].forEach((ev) =>
      zone.addEventListener(ev, (e) => {
        e.preventDefault();
        zone.classList.remove("border-indigo-500", "bg-indigo-50/70");
      })
    );
    zone.addEventListener("drop", (e) => {
      const files = e.dataTransfer?.files;
      if (files && files.length) {
        input.files = files;
        input.dispatchEvent(new Event("change"));
      }
    });
  }

  window.bindOpsEvents = function () {
    // Notification bell
    document.getElementById("btn-notif-bell")?.addEventListener("click", () => {
      window.refreshNotifications();
      document.getElementById("notif-drawer").classList.remove("hidden");
    });
    document.getElementById("btn-notif-close")?.addEventListener("click", () => {
      document.getElementById("notif-drawer").classList.add("hidden");
    });
    document.getElementById("btn-notif-read-all")?.addEventListener("click", async () => {
      await fetch("/api/notifications/read-all", { method: "POST" });
      await window.refreshNotifications();
      showToast("All notifications marked as read.");
    });
    document.getElementById("notif-list")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-notif-jump]");
      if (!btn) return;
      document.getElementById("notif-drawer").classList.add("hidden");
      if (typeof window.switchTab === "function") window.switchTab(btn.dataset.notifJump);
    });

    // Drawers close
    document.getElementById("btn-sku-drawer-close")?.addEventListener("click", () => {
      document.getElementById("sku-drawer").classList.add("hidden");
    });
    document.getElementById("btn-apr-drawer-close")?.addEventListener("click", () => {
      document.getElementById("apr-drawer").classList.add("hidden");
    });

    document.getElementById("sku-drawer-body")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-drw-act]");
      if (!btn) return;
      const { drwAct, sku } = btn.dataset;
      document.getElementById("sku-drawer").classList.add("hidden");
      if (drwAct === "restock" && typeof window.createStockReq === "function") window.createStockReq(sku, 15);
      else if (drwAct === "po") window.openPoModal([{ sku }]);
      else if (drwAct === "edit" && typeof window.openSkuModal === "function") window.openSkuModal("UPDATE", sku);
      else if (drwAct === "delete" && typeof window.requestDeleteSku === "function") window.requestDeleteSku(sku);
    });

    // Invoices tab controls
    document.getElementById("inv-tab-search")?.addEventListener("input", renderInvoicesView);
    document.querySelectorAll("[data-invtab-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        invTabFilter = btn.dataset.invtabFilter;
        document.querySelectorAll("[data-invtab-filter]").forEach((el) => {
          const active = el.dataset.invtabFilter === invTabFilter;
          el.className = `px-2.5 py-1 rounded-lg text-[11px] font-semibold ${active ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`;
        });
        renderInvoicesView();
      });
    });

    document.getElementById("invoices-tab-tbody")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-mark-paid]");
      if (!btn) return;
      const inv = opsInvoices.find((i) => String(i.id) === String(btn.dataset.markPaid));
      if (!inv) return;
      if (!confirm(`Queue Manager approval to mark ${inv.invoice_no} (${fmtINR(inv.total_amount)}) as PAID?`)) return;
      try {
        const r = await fetch(`/api/invoices/${encodeURIComponent(inv.id)}/mark-paid`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            invoiceNo: inv.invoice_no,
            vendor: inv.vendor,
            amount: inv.total_amount,
            requestedBy: window.currentUser?.name || "Manager",
          }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Failed");
        showToast(`Mark-Paid queued for approval (${inv.invoice_no}).`);
        if (typeof window.refreshData === "function") await window.refreshData();
        window.refreshNotifications();
      } catch (err) {
        showToast("Error: " + err.message, true);
      }
    });

    document.getElementById("btn-inv-remind")?.addEventListener("click", async () => {
      try {
        const r = await fetch("/api/invoices/remind", { method: "POST" });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Reminder failed");
        showToast(d.count ? `Sent reminder for ${d.count} unpaid invoice(s) to Slack!` : d.message);
      } catch (err) {
        showToast("Reminder error: " + err.message, true);
      }
    });

    // PO Modal controls
    document.getElementById("btn-open-po")?.addEventListener("click", () => window.openPoModal());
    document.getElementById("btn-open-po-watchlist")?.addEventListener("click", () => window.openPoModal());
    document.getElementById("btn-po-cancel")?.addEventListener("click", () => {
      document.getElementById("po-modal").classList.add("hidden");
    });

    document.getElementById("po-draft-rows")?.addEventListener("input", (e) => {
      if (e.target.dataset.poQty !== undefined) poDraftItems[Number(e.target.dataset.poQty)].qty = Math.max(1, Number(e.target.value || 1));
      if (e.target.dataset.poCost !== undefined) poDraftItems[Number(e.target.dataset.poCost)].unitCost = Math.max(0, Number(e.target.value || 0));
      const total = poDraftItems.reduce((s, i) => s + Number(i.qty || 0) * Number(i.unitCost || 0), 0);
      const totalEl = document.getElementById("po-draft-total");
      if (totalEl) totalEl.textContent = fmtINR(total);
    });
    document.getElementById("po-draft-rows")?.addEventListener("click", (e) => {
      const rm = e.target.closest("[data-po-rm]");
      if (!rm) return;
      poDraftItems.splice(Number(rm.dataset.poRm), 1);
      renderPoDraftRows();
    });

    document.getElementById("po-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = document.getElementById("po-submit-btn");
      btn.disabled = true;
      btn.textContent = "Generating PO PDF...";
      try {
        const r = await fetch("/api/purchase-orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vendor: document.getElementById("po-vendor").value.trim(),
            vendorEmail: document.getElementById("po-vendor-email").value.trim(),
            notes: document.getElementById("po-notes").value.trim(),
            items: poDraftItems,
            createdBy: window.currentUser?.name || "Manager",
          }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "PO creation failed");
        document.getElementById("po-modal").classList.add("hidden");
        showToast(`PO ${d.po.poNo} created, queued & sent to Slack! (${d.slackRes?.slack || "ok"})`);
        if (typeof window.refreshData === "function") await window.refreshData();
        await window.loadInvoicesTab();
        window.refreshNotifications();
      } catch (err) {
        showToast("PO error: " + err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = "Generate PO PDF & Queue Approval";
      }
    });

    // Wire Drag-and-Drop upload zones
    wireDropzone("invoice-dropzone", "invoice-file", "invoice-drop-label");
    wireDropzone("excel-dropzone", "excel-file", "excel-drop-label");
  };
})();
