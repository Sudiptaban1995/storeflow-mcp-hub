import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { GoogleGenAI } from "@google/genai";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const GEMINI_MODELS = [
  process.env.GEMINI_MODEL,
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
].filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

async function callWithTimeout(promise, ms = 25000, label = "Gemini") {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`${label} timed out after ${ms}ms`);
          err.status = 504;
          reject(err);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiJson(contents) {
  let lastErr = null;
  for (const model of GEMINI_MODELS) {
    try {
      const response = await callWithTimeout(
        ai.models.generateContent({
          model,
          contents,
          config: { responseMimeType: "application/json" },
        }),
        25000,
        model
      );
      return { json: extractJsonObject(response.text), model };
    } catch (err) {
      lastErr = err;
      const status = err?.status || 0;
      const msg = String(err?.message || "");
      const isRetryable =
        status === 503 ||
        status === 504 ||
        status === 429 ||
        status === 404 ||
        /UNAVAILABLE|RESOURCE_EXHAUSTED|NOT_FOUND|high demand|no longer available|timed out/i.test(msg);
      if (!isRetryable) throw err;
      console.warn(`[GEMINI] ${model} failed (${status || "err"}), falling back to next model...`);
    }
  }
  throw lastErr || new Error("All Gemini models failed.");
}

function extractJsonObject(rawText) {
  const text = String(rawText || "").trim();
  if (!text) throw new Error("Gemini returned an empty response.");
  try {
    return JSON.parse(text);
  } catch {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(text.slice(start, end + 1));
    }
    throw new Error("Could not parse structured JSON response from Gemini.");
  }
}

function stripOrdsMeta(row) {
  if (!row || typeof row !== "object") return row;
  const { links, password_hash, token, payload_json, ...rest } = row;
  return rest;
}

function sanitizeArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeMimeType(mimeType) {
  const lower = String(mimeType || "").trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  return lower || "application/octet-stream";
}

function toDateOnly(val) {
  if (!val) return "";
  const s = String(val);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

export async function callMcpTool(script, toolName, args = {}) {
  const scriptPath = path.isAbsolute(script) ? script : path.resolve(__dirname, script);
  const transport = new StdioClientTransport({
    command: "node",
    args: [scriptPath],
    env: process.env,
  });
  const client = new Client({ name: "storeflow-hub", version: "1.0.0" });
  await client.connect(transport);
  try {
    const res = await client.callTool({ name: toolName, arguments: args });
    const text = res.content.map((c) => c.text).join("\n");
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } finally {
    await client.close();
  }
}

function formatHistoryForPrompt(history = []) {
  if (!Array.isArray(history) || !history.length) return "(No prior conversation turns)";
  return history
    .slice(-12)
    .map((m) => {
      const role = String(m?.role || "").toLowerCase() === "assistant" ? "Assistant" : "User";
      const text = String(m?.text || "").trim().slice(0, 1200);
      return text ? `${role}: ${text}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

export async function generateStatement(
  question = "Give me today's store briefing across stock, invoices, and pending approvals.",
  { history = [] } = {}
) {
  const [rawInventory, rawInvoices, rawApprovals] = await Promise.all([
    callMcpTool("mcp/inventory.js", "get_stock_levels"),
    callMcpTool("mcp/invoices.js", "get_invoice_summary"),
    callMcpTool("mcp/approvals.js", "list_requests"),
  ]);

  const inventory = sanitizeArray(rawInventory).map(stripOrdsMeta);
  const invoices = sanitizeArray(rawInvoices).map(stripOrdsMeta);
  const approvals = sanitizeArray(rawApprovals).map(stripOrdsMeta);

  const sources = { inventory, invoices, approvals };
  const mcpToolsUsed = [
    "inventory.get_stock_levels",
    "invoices.get_invoice_summary",
    "approvals.list_requests",
  ];
  const historyText = formatHistoryForPrompt(history);

  const prompt = `
You are StoreFlow AI, a strict task-specific, conversation-aware store operations assistant backed by Oracle Autonomous AI DB via MCP tools.
Currency is ALWAYS Indian Rupees (₹), NEVER dollars ($).

Conversation History (oldest to newest — USE THIS to resolve references like "this sku", "that item", "it", "those", or follow-up answers supplying missing fields from an earlier turn):
${historyText}

Latest User message: "${String(question).replaceAll('"', '\\"')}"

How to use conversation history + MCP tools:
- If the latest message refers to an item/SKU mentioned in the Conversation History (e.g. "add 10 more qty for this sku" after you just replied with SKU-204), RESOLVE the exact SKU from history!
- If history mentioned ONE unambiguous SKU and the user gives the exact signed qty delta (e.g. "add 10 more qty"), and that SKU exists in Live Oracle MCP Data inventory, return mode="ACTION" with DELTA_STOCK.
- If the user says "this sku" / "it" after history mentioned MULTIPLE SKUs (or none), return mode="NEED_INFO" and explicitly ask WHICH SKU(s) to update/create and confirm the exact quantity / missing fields (list the candidate SKUs from history!).
- If the user mentions adding/receiving items from a supplier invoice and it is a NEW SKU (not in Live Oracle MCP Data inventory) or missing required details, return mode="NEED_INFO" asking which SKU to create/update, how many units, and all missing fields (name, category, qty, unit_price, reorder_level).
- If the user is answering a previous NEED_INFO turn, MERGE the fields from earlier turns with the latest message so they don't have to repeat themselves!

Classify the message into EXACTLY ONE mode:
1. "QUERY": read-only question, count, filter, summary, or briefing. Answer ONLY what was asked.
2. "NEED_INFO": user wants to CREATE, UPDATE, DELETE, or adjust stock (CRUD), OR ambiguity exists (multiple/unclear SKUs from history), OR one or more mandatory fields are missing.
   NEVER invent, assume, or fill default values for any missing field! Ask clearly for the missing fields and give one short example command they can type next.
3. "ACTION": user explicitly provided (directly or unambiguously across Conversation History) ALL mandatory fields for the requested CRUD operation(s).

Mandatory fields (DO NOT assume or invent any of these):
- CREATE_SKU: sku, name, category, qty, unit_price, reorder_level
- UPDATE_SKU: sku AND at least one field explicitly given to update (name, category, qty, reorder_level, or unit_price)
- DELTA_STOCK: sku AND delta (exact signed quantity to add or subtract)
- DELETE_SKU: sku (must exist in Live Oracle MCP Data inventory)

Return STRICT JSON with this exact shape:
{
  "mode": "QUERY" | "NEED_INFO" | "ACTION",
  "missingFields": ["list missing field names or ambiguity if mode=NEED_INFO"],
  "title": "Short title for approval request (only if mode=ACTION)",
  "statement": "Direct answer (QUERY), clear question asking which SKU/qty/missing fields + example (NEED_INFO), or summary of queued action (ACTION)",
  "amount": 0,
  "actions": []
}

When mode is "ACTION", each item in "actions" must use:
- CREATE_SKU: { "type": "CREATE_SKU", "sku": "UPPER", "name": "...", "category": "...", "qty": number, "reorder_level": number, "unit_price": number }
- UPDATE_SKU: { "type": "UPDATE_SKU", "sku": "UPPER", ...only explicitly provided fields... }
- DELTA_STOCK: { "type": "DELTA_STOCK", "sku": "UPPER", "delta": number }
- DELETE_SKU: { "type": "DELETE_SKU", "sku": "UPPER" }

When mode is "QUERY" or "NEED_INFO", "actions" MUST be [].

Live Oracle MCP Data:
${JSON.stringify(sources, null, 2)}
`;

  const { json: plan, model: modelUsed } = await callGeminiJson(prompt);
  const actions = Array.isArray(plan.actions) ? plan.actions : [];

  // Hard JS guardrail: block ANY incomplete or invalid ACTION even if Gemini tries to fill defaults
  const missing = [];
  for (const a of actions) {
    const skuUpper = String(a?.sku || "").trim().toUpperCase();
    if (a.type === "CREATE_SKU") {
      for (const field of ["sku", "name", "category", "qty", "unit_price", "reorder_level"]) {
        if (a[field] === undefined || a[field] === null || String(a[field]).trim() === "") {
          missing.push(`${field} (for CREATE ${skuUpper || "new SKU"})`);
        }
      }
      for (const numField of ["qty", "unit_price", "reorder_level"]) {
        if (a[numField] !== undefined && (Number.isNaN(Number(a[numField])) || Number(a[numField]) < 0)) {
          missing.push(`non-negative ${numField} (for CREATE ${skuUpper || "new SKU"})`);
        }
      }
    } else if (a.type === "UPDATE_SKU") {
      if (!skuUpper) missing.push("sku");
      const exists = inventory.some((item) => String(item.sku || "").toUpperCase() === skuUpper);
      if (skuUpper && !exists) missing.push(`valid existing SKU (${skuUpper} not found in DB)`);
      const hasChange = ["name", "category", "qty", "reorder_level", "unit_price"].some(
        (f) => a[f] !== undefined && a[f] !== null && String(a[f]).trim() !== ""
      );
      if (!hasChange) missing.push("at least one field to update (name, category, qty, reorder_level, unit_price)");
    } else if (a.type === "DELTA_STOCK") {
      if (!skuUpper) missing.push("sku");
      const deltaNum = Number(a.delta);
      if (a.delta === undefined || a.delta === null || Number.isNaN(deltaNum) || deltaNum === 0) {
        missing.push("delta quantity (e.g. +10 or -2)");
      } else if (deltaNum < 0) {
        const exists = inventory.some((item) => String(item.sku || "").toUpperCase() === skuUpper);
        if (skuUpper && !exists) missing.push(`valid existing SKU (${skuUpper} not found in DB for deduction)`);
      }
    } else if (a.type === "DELETE_SKU") {
      if (!skuUpper) missing.push("sku");
      const exists = inventory.some((item) => String(item.sku || "").toUpperCase() === skuUpper);
      if (skuUpper && !exists) missing.push(`valid existing SKU (${skuUpper} not found in DB)`);
    }
  }

  if (missing.length > 0) {
    return {
      mode: "NEED_INFO",
      missingFields: missing,
      title: "",
      statement: `I can't submit this request yet. Please provide: **${missing.join(", ")}**.\n\nExample: **Create SKU-1100, Laser Printer, category Printer, qty 10, reorder 5, price 12999**`,
      amount: 0,
      actions: [],
      mcpToolsUsed,
      modelUsed,
      sources,
    };
  }

  if (plan.mode === "ACTION" && actions.length > 0) {
    mcpToolsUsed.push("approvals.create_approval");
  }

  return {
    mode: plan.mode || "QUERY",
    missingFields: plan.missingFields || [],
    title: plan.title || question,
    statement: plan.statement || "",
    amount: Number(plan.amount || 0),
    actions: plan.mode === "ACTION" ? actions : [],
    mcpToolsUsed,
    modelUsed,
    sources,
  };
}

export async function extractInvoiceFromFile(buffer, mimeType) {
  const base64 = buffer.toString("base64");
  const normalizedMime = normalizeMimeType(mimeType);
  const prompt = `
Extract vendor invoice or receipt details as strict JSON with this exact shape:
{
  "invoiceNo": "string",
  "vendor": "string",
  "dueDate": "YYYY-MM-DD",
  "gst": 0,
  "total": 0,
  "items": [
    {
      "sku": "SKU-101",
      "name": "Item description",
      "category": "Category",
      "qtyDelta": 10,
      "unitCost": 980
    }
  ]
}
Keep the exact SKU code printed on the invoice (even if it is a new SKU not in existing inventory). Return JSON only.
`;

  const [{ json: parsed }, rawInventory] = await Promise.all([
    callGeminiJson([
      { inlineData: { data: base64, mimeType: normalizedMime } },
      { text: prompt },
    ]),
    callMcpTool("mcp/inventory.js", "get_stock_levels").catch(() => []),
  ]);
  const stockMap = new Map(
    sanitizeArray(rawInventory).map((it) => [String(it.sku || "").trim().toUpperCase(), it])
  );

  const enrichedItems = (parsed.items ?? []).map((item) => {
    const skuCode = String(item.sku || "").trim().toUpperCase();
    const qtyDelta = Number(item.qtyDelta ?? 0) || 0;
    const unitCost = Number(item.unitCost ?? 0) || 0;
    const existing = stockMap.get(skuCode);
    const exists = Boolean(existing);
    const currentQty = exists ? Number(existing.qty ?? 0) : 0;
    const currentPrice = exists ? Number(existing.unit_price ?? 0) : 0;
    const priceChangePct =
      exists && currentPrice > 0 && unitCost > 0
        ? Math.round(((unitCost - currentPrice) / currentPrice) * 1000) / 10
        : 0;
    const priceAnomaly = exists && Math.abs(priceChangePct) >= 15;
    return {
      ...item,
      sku: skuCode,
      qtyDelta,
      unitCost,
      exists,
      currentQty,
      currentPrice,
      priceChangePct,
      priceAnomaly,
      afterQty: currentQty + qtyDelta,
    };
  });

  return {
    ...parsed,
    total: Number(parsed.total ?? 0) || 0,
    gst: Number(parsed.gst ?? 0) || 0,
    items: enrichedItems,
  };
}

// =====================================================================
// INTERACTIVE MANAGER AI REPORT BUILDER (Declarative Read-Only SELECT)
// =====================================================================

const REPORT_TABLE_SCHEMAS = {
  sf_inventory: {
    description: "Live store inventory SKUs, stock quantities, reorder levels, prices, and computed valuations.",
    fields: [
      "sku",
      "name",
      "category",
      "qty",
      "reorder_level",
      "unit_price",
      "stock_value",
      "reorder_gap",
      "restock_cost",
      "stock_status",
    ],
    defaultColumns: ["sku", "name", "category", "qty", "reorder_level", "unit_price", "stock_value", "stock_status"],
    currencyFields: ["unit_price", "stock_value", "restock_cost"],
  },
  sf_invoices: {
    description: "Vendor invoices with amounts, statuses (PAID/PENDING/OVERDUE), due dates, and computed days_to_due/is_overdue.",
    fields: ["id", "invoice_no", "vendor", "total_amount", "status", "due_date", "days_to_due", "is_overdue"],
    defaultColumns: ["invoice_no", "vendor", "total_amount", "status", "due_date", "days_to_due"],
    currencyFields: ["total_amount"],
  },
  sf_approval_requests: {
    description: "Store approval workflow requests (stock changes, CRUD, invoices) with status, requester, amount, and timestamps.",
    fields: ["id", "requested_by", "title", "target_server", "target_tool", "amount", "status", "stage", "created_at", "decided_at"],
    defaultColumns: ["id", "title", "requested_by", "amount", "status", "stage", "created_at"],
    currencyFields: ["amount"],
  },
  sf_users: {
    description: "Registered store user accounts (sanitized, no password hashes).",
    fields: ["id", "name", "email", "role"],
    defaultColumns: ["id", "name", "email", "role"],
    currencyFields: [],
  },
};

function enrichReportDatasets({ inventory, invoices, approvals, users }) {
  const todayMs = new Date().setHours(0, 0, 0, 0);

  const sf_inventory = inventory.map((i) => {
    const qty = Number(i.qty || 0);
    const reorderLevel = Number(i.reorder_level || 0);
    const unitPrice = Number(i.unit_price || 0);
    const reorderGap = Math.max(0, reorderLevel - qty);
    const stockStatus = qty === 0 ? "OUT_OF_STOCK" : qty < reorderLevel ? "LOW_STOCK" : "HEALTHY";
    return {
      sku: String(i.sku || "").trim().toUpperCase(),
      name: String(i.name || ""),
      category: String(i.category || "General"),
      qty,
      reorder_level: reorderLevel,
      unit_price: unitPrice,
      stock_value: Number((qty * unitPrice).toFixed(2)),
      reorder_gap: reorderGap,
      restock_cost: Number((reorderGap * unitPrice).toFixed(2)),
      stock_status: stockStatus,
    };
  });

  const sf_invoices = invoices.map((inv) => {
    const dueDate = toDateOnly(inv.due_date);
    const dueMs = dueDate ? new Date(`${dueDate}T00:00:00`).getTime() : NaN;
    const daysToDue = Number.isNaN(dueMs) ? null : Math.round((dueMs - todayMs) / 86400000);
    const status = String(inv.status || "PENDING").trim().toUpperCase();
    const isOverdue = status === "OVERDUE" || (status !== "PAID" && daysToDue !== null && daysToDue < 0);
    return {
      id: inv.id,
      invoice_no: String(inv.invoice_no || ""),
      vendor: String(inv.vendor || "Unknown"),
      total_amount: Number(inv.total_amount || 0),
      status,
      due_date: dueDate,
      days_to_due: daysToDue,
      is_overdue: isOverdue ? "YES" : "NO",
    };
  });

  const sf_approval_requests = approvals.map((req) => ({
    id: req.id,
    requested_by: String(req.requested_by || "Unknown"),
    title: String(req.title || ""),
    target_server: String(req.target_server || ""),
    target_tool: String(req.target_tool || ""),
    amount: Number(req.amount || 0),
    status: String(req.status || "PENDING").trim().toUpperCase(),
    stage: String(req.stage || ""),
    created_at: toDateOnly(req.created_at),
    decided_at: toDateOnly(req.decided_at),
  }));

  const sf_users = users.map((u) => ({
    id: u.id,
    name: String(u.name || ""),
    email: String(u.email || ""),
    role: String(u.role || "associate").toLowerCase(),
  }));

  return { sf_inventory, sf_invoices, sf_approval_requests, sf_users };
}

function matchesCondition(row, cond) {
  if (!cond || !cond.field) return true;
  const rawLeft = row[cond.field];
  const rawRight = cond.value;
  const op = String(cond.op || "=").trim().toLowerCase();

  if (op === "is_null") return rawLeft === null || rawLeft === undefined || rawLeft === "";
  if (op === "not_null") return rawLeft !== null && rawLeft !== undefined && rawLeft !== "";

  if (op === "in" && Array.isArray(rawRight)) {
    const leftNorm = String(rawLeft ?? "").toLowerCase();
    return rawRight.map((v) => String(v).toLowerCase()).includes(leftNorm);
  }
  if (op === "contains" || op === "like") {
    return String(rawLeft ?? "").toLowerCase().includes(String(rawRight ?? "").replaceAll("%", "").toLowerCase());
  }

  const leftNum = Number(rawLeft);
  const rightNum = Number(rawRight);
  const bothNumeric =
    rawLeft !== "" && rawLeft !== null && rawLeft !== undefined &&
    rawRight !== "" && rawRight !== null && rawRight !== undefined &&
    !Number.isNaN(leftNum) && !Number.isNaN(rightNum);

  if (op === "=" || op === "==" || op === "eq") {
    return bothNumeric ? leftNum === rightNum : String(rawLeft ?? "").toLowerCase() === String(rawRight ?? "").toLowerCase();
  }
  if (op === "!=" || op === "<>" || op === "neq") {
    return bothNumeric ? leftNum !== rightNum : String(rawLeft ?? "").toLowerCase() !== String(rawRight ?? "").toLowerCase();
  }
  if (op === "<" || op === "lt") return bothNumeric && leftNum < rightNum;
  if (op === "<=" || op === "lte") return bothNumeric && leftNum <= rightNum;
  if (op === ">" || op === "gt") return bothNumeric && leftNum > rightNum;
  if (op === ">=" || op === "gte") return bothNumeric && leftNum >= rightNum;
  return true;
}

function executeSelectPlan(datasets, spec) {
  const tableName = REPORT_TABLE_SCHEMAS[spec?.table] ? spec.table : "sf_inventory";
  const schema = REPORT_TABLE_SCHEMAS[tableName];
  const sourceRows = datasets[tableName] || [];
  const where = Array.isArray(spec?.where) ? spec.where : [];
  const logic = String(spec?.whereLogic || "AND").toUpperCase() === "OR" ? "OR" : "AND";

  let filtered = sourceRows.filter((row) => {
    if (!where.length) return true;
    return logic === "OR"
      ? where.some((c) => matchesCondition(row, c))
      : where.every((c) => matchesCondition(row, c));
  });

  const isGrouped = Boolean(spec?.groupBy && schema.fields.includes(spec.groupBy));
  let resultRows = filtered;
  let columns = [];

  if (isGrouped) {
    const groupField = spec.groupBy;
    const aggregates = Array.isArray(spec.aggregates) && spec.aggregates.length
      ? spec.aggregates
      : [{ alias: "row_count", fn: "count", field: groupField }];

    const buckets = new Map();
    for (const row of filtered) {
      const key = String(row[groupField] ?? "Unspecified");
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(row);
    }

    resultRows = Array.from(buckets.entries()).map(([key, grpRows]) => {
      const out = { [groupField]: key };
      for (const agg of aggregates) {
        const alias = String(agg.alias || `${agg.fn}_${agg.field || "rows"}`).replace(/[^a-zA-Z0-9_]/g, "_");
        const fn = String(agg.fn || "count").toLowerCase();
        if (fn === "count") {
          out[alias] = grpRows.length;
        } else {
          const vals = grpRows
            .map((r) => Number(r[agg.field]))
            .filter((v) => !Number.isNaN(v));
          if (!vals.length) {
            out[alias] = 0;
          } else if (fn === "sum") {
            out[alias] = Number(vals.reduce((a, b) => a + b, 0).toFixed(2));
          } else if (fn === "avg") {
            out[alias] = Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2));
          } else if (fn === "min") {
            out[alias] = Number(Math.min(...vals).toFixed(2));
          } else if (fn === "max") {
            out[alias] = Number(Math.max(...vals).toFixed(2));
          } else {
            out[alias] = grpRows.length;
          }
        }
      }
      return out;
    });

    columns = resultRows.length ? Object.keys(resultRows[0]) : [groupField, ...aggregates.map((a) => a.alias || "value")];
  } else {
    const requestedCols = Array.isArray(spec?.columns)
      ? spec.columns.filter((c) => schema.fields.includes(c))
      : [];
    columns = requestedCols.length ? requestedCols : schema.defaultColumns;
    resultRows = filtered.map((r) => {
      const proj = {};
      for (const c of columns) proj[c] = r[c];
      return proj;
    });
  }

  // Order by
  if (spec?.orderBy?.field && columns.includes(spec.orderBy.field)) {
    const field = spec.orderBy.field;
    const desc = String(spec.orderBy.dir || "ASC").toUpperCase() === "DESC";
    resultRows.sort((a, b) => {
      const av = a[field];
      const bv = b[field];
      const an = Number(av);
      const bn = Number(bv);
      if (av !== "" && bv !== "" && !Number.isNaN(an) && !Number.isNaN(bn)) {
        return desc ? bn - an : an - bn;
      }
      return desc
        ? String(bv ?? "").localeCompare(String(av ?? ""))
        : String(av ?? "").localeCompare(String(bv ?? ""));
    });
  }

  const totalMatched = resultRows.length;
  const limit = Math.min(Math.max(Number(spec?.limit || 100) || 100, 1), 250);
  const limitedRows = resultRows.slice(0, limit);

  return {
    table: tableName,
    isGrouped,
    columns,
    rows: limitedRows,
    totalMatched,
    sourceCount: sourceRows.length,
    currencyFields: Array.isArray(spec?.currencyFields) && spec.currencyFields.length
      ? spec.currencyFields.filter((c) => columns.includes(c))
      : schema.currencyFields.filter((c) => columns.includes(c)),
  };
}

function formatReadableSql({ table, columns, where, whereLogic, groupBy, aggregates, orderBy, limit }) {
  const selectParts = groupBy
    ? [
        groupBy,
        ...(aggregates || []).map((a) => {
          const fn = String(a.fn || "COUNT").toUpperCase();
          const field = fn === "COUNT" && !a.field ? "*" : a.field || "*";
          return `${fn}(${field}) AS ${a.alias || "value"}`;
        }),
      ]
    : columns && columns.length
      ? columns
      : ["*"];

  let sql = `SELECT ${selectParts.join(", ")}\nFROM ${table}`;
  if (Array.isArray(where) && where.length) {
    const logic = String(whereLogic || "AND").toUpperCase() === "OR" ? " OR " : " AND ";
    const clauses = where.map((w) => {
      const val = Array.isArray(w.value)
        ? `(${w.value.map((v) => `'${String(v)}'`).join(", ")})`
        : typeof w.value === "number"
          ? w.value
          : `'${String(w.value ?? "")}'`;
      return `${w.field} ${String(w.op || "=").toUpperCase()} ${val}`;
    });
    sql += `\nWHERE ${clauses.join(logic)}`;
  }
  if (groupBy) sql += `\nGROUP BY ${groupBy}`;
  if (orderBy?.field) sql += `\nORDER BY ${orderBy.field} ${String(orderBy.dir || "ASC").toUpperCase()}`;
  if (limit) sql += `\nFETCH FIRST ${limit} ROWS ONLY;`;
  else sql += ";";
  return sql;
}

function computeVerifiedKpis(datasets, primaryResult) {
  const inv = datasets.sf_inventory;
  const invoices = datasets.sf_invoices;
  const approvals = datasets.sf_approval_requests;

  const totalInvValue = inv.reduce((s, r) => s + r.stock_value, 0);
  const lowStockCount = inv.filter((r) => r.qty < r.reorder_level).length;
  const outStockCount = inv.filter((r) => r.qty === 0).length;
  const estRestockCost = inv.reduce((s, r) => s + r.restock_cost, 0);
  const overdueInvoices = invoices.filter((r) => r.is_overdue === "YES");
  const overdueAmount = overdueInvoices.reduce((s, r) => s + r.total_amount, 0);
  const pendingApprovals = approvals.filter((r) => r.status === "PENDING");
  const pendingAmount = pendingApprovals.reduce((s, r) => s + r.amount, 0);

  const kpis = [
    { label: "Matched Records", value: primaryResult.totalMatched, format: "number", note: `of ${primaryResult.sourceCount} in ${primaryResult.table}` },
  ];

  // Add primary numeric aggregate directly from the query result (avoid duplicating restock_cost on sf_inventory)
  const skipDup = primaryResult.table === "sf_inventory" ? ["unit_price", "restock_cost"] : ["unit_price"];
  const nonUnitCurrency = primaryResult.currencyFields.filter((c) => !skipDup.includes(c));
  const preferredOrder = ["stock_value", "total_amount", "amount", "restock_cost"];
  const firstCurrency =
    preferredOrder.find((c) => nonUnitCurrency.includes(c)) ||
    nonUnitCurrency[0] ||
    null;
  if (firstCurrency) {
    const sumVal = primaryResult.rows.reduce((s, r) => s + (Number(r[firstCurrency]) || 0), 0);
    kpis.push({
      label: `Total ${firstCurrency.replaceAll("_", " ")}`,
      value: Number(sumVal.toFixed(2)),
      format: "currency",
      note: "From matched rows",
    });
  } else {
    const numericCol = primaryResult.columns.find((c) => c !== "id" && primaryResult.rows.some((r) => typeof r[c] === "number"));
    if (numericCol) {
      const sumVal = primaryResult.rows.reduce((s, r) => s + (Number(r[numericCol]) || 0), 0);
      kpis.push({
        label: `Total ${numericCol.replaceAll("_", " ")}`,
        value: Number(sumVal.toFixed(2)),
        format: "number",
        note: "Sum of matched rows",
      });
    }
  }

  if (primaryResult.table === "sf_inventory") {
    kpis.push({ label: "Below Reorder", value: lowStockCount, format: "number", note: `${outStockCount} out of stock` });
    kpis.push({ label: "Est. Restock Cost", value: Number(estRestockCost.toFixed(2)), format: "currency", note: `Total stock value: ₹${Math.round(totalInvValue).toLocaleString("en-IN")}` });
  } else if (primaryResult.table === "sf_invoices") {
    kpis.push({ label: "Overdue Invoices", value: overdueInvoices.length, format: "number", note: `₹${Math.round(overdueAmount).toLocaleString("en-IN")} exposure` });
    const paidSum = invoices.filter((r) => r.status === "PAID").reduce((s, r) => s + r.total_amount, 0);
    kpis.push({ label: "Paid Invoices Total", value: Number(paidSum.toFixed(2)), format: "currency", note: `${invoices.length} total invoices` });
  } else if (primaryResult.table === "sf_approval_requests") {
    kpis.push({ label: "Pending Approvals", value: pendingApprovals.length, format: "number", note: `₹${Math.round(pendingAmount).toLocaleString("en-IN")} awaiting decision` });
    const approvedCount = approvals.filter((r) => r.status === "APPROVED").length;
    kpis.push({ label: "Approved Requests", value: approvedCount, format: "number", note: `${approvals.length} total logged` });
  } else {
    const managers = datasets.sf_users.filter((u) => u.role === "manager").length;
    kpis.push({ label: "Managers", value: managers, format: "number", note: `${datasets.sf_users.length - managers} associates` });
    kpis.push({ label: "Pending Approvals", value: pendingApprovals.length, format: "number", note: "Current store queue" });
  }

  return kpis;
}

export async function generateInteractiveReport(idea, { users = [], requestedBy = "Manager" } = {}) {
  const cleanIdea = String(idea || "").trim();
  if (!cleanIdea) throw new Error("Please enter a report idea or question.");

  // STEP 1: Fetch live data from all Oracle MCP servers
  const [rawInventory, rawInvoices, rawApprovals] = await Promise.all([
    callMcpTool("mcp/inventory.js", "get_stock_levels"),
    callMcpTool("mcp/invoices.js", "get_invoice_summary"),
    callMcpTool("mcp/approvals.js", "list_requests"),
  ]);

  const datasets = enrichReportDatasets({
    inventory: sanitizeArray(rawInventory).map(stripOrdsMeta),
    invoices: sanitizeArray(rawInvoices).map(stripOrdsMeta),
    approvals: sanitizeArray(rawApprovals).map(stripOrdsMeta),
    users: sanitizeArray(users).map(stripOrdsMeta),
  });

  const metadataSummary = {
    sf_inventory: {
      rowCount: datasets.sf_inventory.length,
      categories: [...new Set(datasets.sf_inventory.map((i) => i.category))],
      statuses: [...new Set(datasets.sf_inventory.map((i) => i.stock_status))],
    },
    sf_invoices: {
      rowCount: datasets.sf_invoices.length,
      vendors: [...new Set(datasets.sf_invoices.map((i) => i.vendor))],
      statuses: [...new Set(datasets.sf_invoices.map((i) => i.status))],
    },
    sf_approval_requests: {
      rowCount: datasets.sf_approval_requests.length,
      statuses: [...new Set(datasets.sf_approval_requests.map((i) => i.status))],
      requesters: [...new Set(datasets.sf_approval_requests.map((i) => i.requested_by))],
    },
    sf_users: {
      rowCount: datasets.sf_users.length,
      roles: [...new Set(datasets.sf_users.map((u) => u.role))],
    },
  };

  // STEP 2: AI reads Manager's idea & generates a declarative read-only SELECT plan
  const plannerPrompt = `
You are a senior retail data analyst designing a READ-ONLY Oracle SQL SELECT query plan for a Store Manager report.
Currency is Indian Rupees (₹).

Manager's report idea: "${cleanIdea.replaceAll('"', '\\"')}"

Available tables & exact columns:
${JSON.stringify(REPORT_TABLE_SCHEMAS, null, 2)}

Live table metadata (counts & distinct values):
${JSON.stringify(metadataSummary, null, 2)}

Return STRICT JSON with this exact shape:
{
  "reportTitle": "Short executive report title",
  "subtitle": "1-line scope description",
  "table": "sf_inventory" | "sf_invoices" | "sf_approval_requests" | "sf_users",
  "columns": ["subset of exact fields from chosen table when not grouping"],
  "where": [
    { "field": "exact_field_name", "op": "="|"!="|"<"|"<="|">"|">="|"contains"|"in", "value": "string|number|array" }
  ],
  "whereLogic": "AND" | "OR",
  "groupBy": null | "exact_field_name_to_group_by",
  "aggregates": [
    { "alias": "snake_case_alias", "fn": "count"|"sum"|"avg"|"min"|"max", "field": "exact_numeric_field" }
  ],
  "orderBy": { "field": "exact_selected_column_or_alias", "dir": "ASC" | "DESC" },
  "limit": 100,
  "currencyFields": ["columns or aggregate aliases representing INR money"],
  "chart": {
    "type": "bar" | "horizontalBar" | "doughnut" | "line",
    "title": "Short chart title",
    "labelField": "exact column or groupBy field for labels",
    "valueField": "exact numeric column or aggregate alias for values"
  },
  "extraTables": [
    {
      "title": "Optional supporting table title (0 to 2 items for cross-table insights)",
      "table": "sf_inventory" | "sf_invoices" | "sf_approval_requests" | "sf_users",
      "columns": ["exact_fields"],
      "where": [],
      "whereLogic": "AND",
      "groupBy": null,
      "aggregates": [],
      "orderBy": { "field": "exact_field", "dir": "DESC" },
      "limit": 10
    }
  ],
  "explanation": "1-2 sentences explaining which SELECT query/tables were selected and why."
}

Rules:
- Use ONLY exact field names from the table schema above.
- If the manager asks for a broad executive briefing, health report, or cross-table overview, pick the most insightful primary table (usually sf_inventory) and add 1-2 extraTables (e.g., sf_invoices overdue/pending and sf_approval_requests pending).
- If the manager asks for low stock / reorder / replenishment, filter stock_status IN ["OUT_OF_STOCK", "LOW_STOCK"] (or reorder_gap > 0) and include restock_cost.
- If grouping (e.g. by category, vendor, status), ensure chart.labelField is the groupBy field and chart.valueField is an aggregate alias.
- Never invent SQL write operations (SELECT only).
`;

  const { json: plan, model: plannerModel } = await callGeminiJson(plannerPrompt);

  // STEP 3: Execute declarative SELECT safely on live Oracle MCP data
  const primaryResult = executeSelectPlan(datasets, plan);
  const extraTables = sanitizeArray(plan.extraTables)
    .slice(0, 2)
    .map((ext) => {
      const exec = executeSelectPlan(datasets, ext);
      return {
        title: ext.title || `Supporting View: ${exec.table}`,
        sql: formatReadableSql({ ...ext, table: exec.table, columns: exec.columns }),
        ...exec,
      };
    });

  const sqlPreview = formatReadableSql({
    table: primaryResult.table,
    columns: primaryResult.columns,
    where: plan.where,
    whereLogic: plan.whereLogic,
    groupBy: primaryResult.isGrouped ? plan.groupBy : null,
    aggregates: plan.aggregates,
    orderBy: plan.orderBy,
    limit: plan.limit || 100,
  });

  const kpis = computeVerifiedKpis(datasets, primaryResult);

  // Ensure chart fields exist on resulting rows
  const validLabel = primaryResult.columns.includes(plan?.chart?.labelField)
    ? plan.chart.labelField
    : primaryResult.columns[0] || "";
  const validValue = primaryResult.columns.includes(plan?.chart?.valueField)
    ? plan.chart.valueField
    : primaryResult.columns.find((c) => c !== validLabel && primaryResult.rows.some((r) => typeof r[c] === "number")) ||
      primaryResult.columns[1] ||
      validLabel;

  const chart = {
    type: ["bar", "horizontalBar", "doughnut", "line"].includes(plan?.chart?.type) ? plan.chart.type : "bar",
    title: plan?.chart?.title || `${primaryResult.reportTitle || plan?.reportTitle || "Report"} Breakdown`,
    labelField: validLabel,
    valueField: validValue,
  };

  // STEP 4: Grounded executive narrative using ONLY verified query output
  const synthesisPrompt = `
You are StoreFlow AI writing an executive Manager Report grounded STRICTLY in the executed Oracle SELECT results below.
Currency is ALWAYS Indian Rupees (₹). Do NOT invent any numbers that are not in the data below.

Manager's idea: "${cleanIdea.replaceAll('"', '\\"')}"
Report title: "${plan.reportTitle || "StoreFlow Executive Report"}"
Executed SELECT:
${sqlPreview}

Verified KPIs:
${JSON.stringify(kpis, null, 2)}

Primary Result Rows (showing up to 40 of ${primaryResult.totalMatched} matched rows):
${JSON.stringify(primaryResult.rows.slice(0, 40), null, 2)}

Supporting Tables:
${JSON.stringify(extraTables.map((t) => ({ title: t.title, rowCount: t.totalMatched, rows: t.rows.slice(0, 15) })), null, 2)}

Return STRICT JSON:
{
  "executiveSummary": "2-4 crisp executive sentences citing exact verified numbers in ₹.",
  "keyFindings": ["3 to 6 concise data-backed bullet findings"],
  "recommendations": [
    { "priority": "HIGH" | "MEDIUM" | "LOW", "action": "Concrete action", "impact": "Expected operational/financial impact" }
  ]
}
`;

  const { json: narrative, model: synthesisModel } = await callGeminiJson(synthesisPrompt);

  return {
    id: `RPT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    generatedAt: new Date().toISOString(),
    generatedBy: requestedBy,
    modelUsed: synthesisModel || plannerModel,
    idea: cleanIdea,
    reportTitle: plan.reportTitle || "StoreFlow AI Report",
    subtitle: plan.subtitle || `Live Oracle query on ${primaryResult.table}`,
    explanation: plan.explanation || `Executed SELECT on ${primaryResult.table} matching ${primaryResult.totalMatched} records.`,
    sqlPreview,
    table: primaryResult.table,
    columns: primaryResult.columns,
    currencyFields: primaryResult.currencyFields,
    rows: primaryResult.rows,
    totalMatched: primaryResult.totalMatched,
    sourceCount: primaryResult.sourceCount,
    isGrouped: primaryResult.isGrouped,
    chart,
    kpis,
    extraTables,
    narrative: {
      executiveSummary: narrative.executiveSummary || "Report generated from live Oracle Autonomous AI DB records.",
      keyFindings: sanitizeArray(narrative.keyFindings),
      recommendations: sanitizeArray(narrative.recommendations),
    },
    tablesQueried: [primaryResult.table, ...extraTables.map((e) => e.table)].filter(
      (v, idx, arr) => arr.indexOf(v) === idx
    ),
  };
}
