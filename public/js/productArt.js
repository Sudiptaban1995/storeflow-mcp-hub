// Studio-grade inline SVG product artwork generator for instant, crisp, offline-safe POS thumbnails
(function () {
  function detectKind(item) {
    const s = `${item?.sku || ""} ${item?.name || ""} ${item?.category || ""}`.toLowerCase();
    if (s.includes("earbud") || s.includes("bullets") || s.includes("tws")) return "earbuds";
    if (s.includes("headphone") || s.includes("wh-ch")) return "headphones";
    if (s.includes("speaker") || s.includes("jbl")) return "speaker";
    if (s.includes("monitor arm") || s.includes("stand")) return "arm";
    if (s.includes("monitor") || s.includes("display") || s.includes("ips")) return "monitor";
    if (s.includes("smartwatch") || s.includes("watch")) return "watch";
    if (s.includes("router") || s.includes("wi-fi") || s.includes("wifi")) return "router";
    if (s.includes("ssd") || s.includes("drive")) return "ssd";
    if (s.includes("power bank") || s.includes("20000mah")) return "powerbank";
    if (s.includes("charger") || s.includes("adapter") || s.includes("gan")) return "charger";
    if (s.includes("keyboard")) return "keyboard";
    if (s.includes("mouse")) return "mouse";
    if (s.includes("webcam") || s.includes("camera")) return "webcam";
    if (s.includes("printer")) return "printer";
    if (s.includes("hub") || s.includes("usb-c")) return "hub";
    if (s.includes("sleeve") || s.includes("bag")) return "sleeve";
    return "device";
  }

  const PALETTES = {
    earbuds: ["#eef2ff", "#c7d2fe", "#4f46e5"],
    headphones: ["#f5f3ff", "#ddd6fe", "#7c3aed"],
    speaker: ["#fff1f2", "#fecdd3", "#e11d48"],
    monitor: ["#eff6ff", "#bfdbfe", "#2563eb"],
    arm: ["#f8fafc", "#cbd5e1", "#334155"],
    watch: ["#ecfdf5", "#a7f3d0", "#059669"],
    router: ["#ecfeff", "#a5f3fc", "#0891b2"],
    ssd: ["#fff7ed", "#fed7aa", "#ea580c"],
    powerbank: ["#fefce8", "#fde68a", "#d97706"],
    charger: ["#f0fdf4", "#bbf7d0", "#16a34a"],
    keyboard: ["#eef2ff", "#cbd5e1", "#1e293b"],
    mouse: ["#f1f5f9", "#cbd5e1", "#475569"],
    webcam: ["#f5f3ff", "#c4b5fd", "#6d28d9"],
    printer: ["#f8fafc", "#cbd5e1", "#0f172a"],
    hub: ["#eff6ff", "#bae6fd", "#0284c7"],
    sleeve: ["#fef2f2", "#e2e8f0", "#475569"],
    device: ["#eef2ff", "#e2e8f0", "#4f46e5"],
  };

  function iconPath(kind, accent) {
    switch (kind) {
      case "earbuds":
        return `<rect x="28" y="34" width="44" height="36" rx="14" fill="#fff" stroke="${accent}" stroke-width="3"/>
                <path d="M28 50h44" stroke="${accent}" stroke-width="2" opacity="0.4"/>
                <circle cx="50" cy="60" r="3" fill="${accent}"/>
                <circle cx="38" cy="24" r="6" fill="${accent}"/><rect x="36" y="28" width="4" height="8" rx="2" fill="${accent}"/>
                <circle cx="62" cy="24" r="6" fill="${accent}"/><rect x="60" y="28" width="4" height="8" rx="2" fill="${accent}"/>`;
      case "headphones":
        return `<path d="M26 56V46a24 24 0 0 1 48 0v10" fill="none" stroke="${accent}" stroke-width="6" stroke-linecap="round"/>
                <rect x="20" y="50" width="14" height="24" rx="7" fill="${accent}"/>
                <rect x="66" y="50" width="14" height="24" rx="7" fill="${accent}"/>
                <rect x="23" y="54" width="4" height="16" rx="2" fill="#fff" opacity="0.35"/>`;
      case "speaker":
        return `<rect x="20" y="32" width="60" height="38" rx="12" fill="${accent}"/>
                <rect x="26" y="38" width="48" height="26" rx="8" fill="#fff" opacity="0.22"/>
                <circle cx="40" cy="51" r="8" fill="#fff" opacity="0.85"/><circle cx="40" cy="51" r="3" fill="${accent}"/>
                <circle cx="62" cy="51" r="6" fill="#fff" opacity="0.7"/>`;
      case "monitor":
        return `<rect x="14" y="20" width="72" height="46" rx="6" fill="#0f172a"/>
                <rect x="19" y="25" width="62" height="36" rx="3" fill="${accent}" opacity="0.85"/>
                <path d="M24 54l16-14 14 10 12-16 10 20z" fill="#fff" opacity="0.4"/>
                <rect x="44" y="66" width="12" height="10" fill="#475569"/>
                <rect x="30" y="76" width="40" height="5" rx="2.5" fill="#1e293b"/>`;
      case "arm":
        return `<rect x="18" y="68" width="22" height="10" rx="3" fill="#334155"/>
                <path d="M29 68V34l26 10 22-14" fill="none" stroke="${accent}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
                <rect x="66" y="18" width="20" height="26" rx="4" fill="#0f172a"/>`;
      case "watch":
        return `<rect x="40" y="14" width="20" height="18" rx="4" fill="#334155"/>
                <rect x="40" y="68" width="20" height="18" rx="4" fill="#334155"/>
                <rect x="30" y="28" width="40" height="44" rx="12" fill="#0f172a" stroke="${accent}" stroke-width="3"/>
                <circle cx="50" cy="50" r="10" fill="none" stroke="#fff" stroke-width="2" opacity="0.6"/>
                <path d="M50 43v7l5 3" stroke="${accent}" stroke-width="3" stroke-linecap="round" fill="none"/>`;
      case "router":
        return `<path d="M26 52V28M50 52V22M74 52V28" stroke="${accent}" stroke-width="4" stroke-linecap="round"/>
                <rect x="16" y="52" width="68" height="20" rx="6" fill="#0f172a"/>
                <circle cx="28" cy="62" r="2.5" fill="#34d399"/><circle cx="38" cy="62" r="2.5" fill="#38bdf8"/><circle cx="48" cy="62" r="2.5" fill="#a5b4fc"/>`;
      case "ssd":
        return `<rect x="28" y="18" width="44" height="64" rx="10" fill="#1e293b"/>
                <rect x="34" y="24" width="32" height="36" rx="6" fill="${accent}"/>
                <rect x="44" y="68" width="12" height="6" rx="2" fill="#94a3b8"/>
                <circle cx="50" cy="42" r="6" fill="#fff" opacity="0.35"/>`;
      case "powerbank":
        return `<rect x="28" y="18" width="44" height="64" rx="8" fill="#1e293b"/>
                <path d="M54 34L42 52h10l-4 16 14-20H51z" fill="#facc15"/>
                <circle cx="40" cy="26" r="2" fill="#4ade80"/><circle cx="47" cy="26" r="2" fill="#4ade80"/><circle cx="54" cy="26" r="2" fill="#4ade80"/>`;
      case "charger":
        return `<rect x="32" y="28" width="36" height="44" rx="9" fill="#fff" stroke="${accent}" stroke-width="3"/>
                <rect x="40" y="18" width="5" height="12" rx="2" fill="#64748b"/>
                <rect x="55" y="18" width="5" height="12" rx="2" fill="#64748b"/>
                <path d="M52 40l-8 12h7l-3 11 9-14h-7z" fill="${accent}"/>`;
      case "keyboard":
        return `<rect x="12" y="32" width="76" height="38" rx="7" fill="#0f172a"/>
                <g fill="${accent}" opacity="0.85">
                  <rect x="18" y="39" width="8" height="7" rx="1.5"/><rect x="29" y="39" width="8" height="7" rx="1.5"/><rect x="40" y="39" width="8" height="7" rx="1.5"/><rect x="51" y="39" width="8" height="7" rx="1.5"/><rect x="62" y="39" width="8" height="7" rx="1.5"/><rect x="73" y="39" width="9" height="7" rx="1.5"/>
                  <rect x="18" y="49" width="12" height="7" rx="1.5"/><rect x="33" y="49" width="8" height="7" rx="1.5"/><rect x="44" y="49" width="8" height="7" rx="1.5"/><rect x="55" y="49" width="8" height="7" rx="1.5"/><rect x="66" y="49" width="16" height="7" rx="1.5"/>
                  <rect x="28" y="59" width="44" height="6" rx="2" fill="#fff" opacity="0.7"/>
                </g>`;
      case "mouse":
        return `<rect x="32" y="20" width="36" height="60" rx="18" fill="#1e293b"/>
                <path d="M50 20v20" stroke="#fff" stroke-width="2" opacity="0.35"/>
                <rect x="47" y="28" width="6" height="12" rx="3" fill="${accent}"/>`;
      case "webcam":
        return `<rect x="22" y="24" width="56" height="34" rx="12" fill="#0f172a"/>
                <circle cx="50" cy="41" r="12" fill="${accent}" opacity="0.4"/>
                <circle cx="50" cy="41" r="7" fill="#fff"/>
                <circle cx="50" cy="41" r="3.5" fill="#0f172a"/>
                <path d="M38 58l-8 16h40l-8-16z" fill="#334155"/>`;
      case "printer":
        return `<rect x="28" y="20" width="44" height="18" rx="3" fill="#fff" stroke="#cbd5e1" stroke-width="2"/>
                <rect x="16" y="36" width="68" height="30" rx="6" fill="#0f172a"/>
                <rect x="28" y="56" width="44" height="24" rx="2" fill="#fff" stroke="${accent}" stroke-width="2"/>
                <circle cx="72" cy="46" r="3" fill="#34d399"/>`;
      case "hub":
        return `<path d="M12 50h14" stroke="#64748b" stroke-width="5" stroke-linecap="round"/>
                <rect x="26" y="34" width="60" height="32" rx="8" fill="#334155"/>
                <rect x="36" y="46" width="8" height="8" rx="1.5" fill="${accent}"/>
                <rect x="49" y="46" width="8" height="8" rx="1.5" fill="${accent}"/>
                <rect x="62" y="46" width="14" height="8" rx="1.5" fill="#fff" opacity="0.8"/>`;
      case "sleeve":
        return `<rect x="16" y="26" width="68" height="50" rx="8" fill="${accent}"/>
                <path d="M16 40h68" stroke="#fff" stroke-width="2.5" stroke-dasharray="4 3" opacity="0.7"/>
                <rect x="68" y="36" width="10" height="8" rx="2" fill="#fff" opacity="0.9"/>`;
      default:
        return `<rect x="24" y="24" width="52" height="52" rx="12" fill="${accent}" opacity="0.85"/>
                <circle cx="50" cy="50" r="14" fill="#fff" opacity="0.85"/>`;
    }
  }

  window.getProductImageSrc = function (item) {
    if (item?.image_url && /^https?:\/\//i.test(item.image_url)) return item.image_url;
    const kind = detectKind(item);
    const [bg1, bg2, accent] = PALETTES[kind] || PALETTES.device;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient></defs>
      <rect width="100" height="100" rx="18" fill="url(#g)"/>
      ${iconPath(kind, accent)}
    </svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  };
})();
