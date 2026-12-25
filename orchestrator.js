import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { GoogleGenAI } from "@google/genai";
import path from "path";
import { fileURLToPath } from "url";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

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

export async function generateStatement(
  question = "Give me today's store briefing across stock, invoices, and pending approvals."
) {
  const [inventory, invoices, approvals] = await Promise.all([
    callMcpTool("mcp/inventory.js", "get_stock_levels"),
    callMcpTool("mcp/invoices.js", "get_invoice_summary"),
    callMcpTool("mcp/approvals.js", "list_requests"),
  ]);

  const sources = { inventory, invoices, approvals };

  const prompt = `
You are StoreFlow AI, a strict task-specific store operations assistant backed by Oracle Autonomous AI DB.
Currency is ALWAYS Indian Rupees (₹), NEVER dollars ($).

User message: "${question}"

Classify the message into EXACTLY ONE mode:
1. "QUERY": read-only question, count, filter, summary, or briefing. Answer ONLY what was asked.
2. "NEED_INFO": user wants to CREATE, UPDATE, DELETE, or adjust stock (CRUD), BUT one or more mandatory fields are missing from their message.
   NEVER invent, assume, or fill default values for any missing field! Ask clearly for the missing fields and give one short example command they can type next.
3. "ACTION": user explicitly provided ALL mandatory fields for the requested CRUD operation(s).

Mandatory fields (DO NOT assume or invent any of these):
- CREATE_SKU: sku, name, category, qty, unit_price, reorder_level
- UPDATE_SKU: sku AND at least one field explicitly given to update (name, category, qty, reorder_level, or unit_price)
- DELTA_STOCK: sku AND delta (exact signed quantity to add or subtract)
- DELETE_SKU: sku (must exist in Live Oracle MCP Data inventory)

Return STRICT JSON with this exact shape:
{
  "mode": "QUERY" | "NEED_INFO" | "ACTION",
  "missingFields": ["list missing field names if mode=NEED_INFO"],
  "title": "Short title for approval request (only if mode=ACTION)",
  "statement": "Direct answer (QUERY), clear list of missing required fields + example (NEED_INFO), or summary of queued action (ACTION)",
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

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: prompt,
    config: { responseMimeType: "application/json" },
  });

  const plan = JSON.parse(response.text);
  const actions = Array.isArray(plan.actions) ? plan.actions : [];

  // Hard JS guardrail: block ANY incomplete ACTION even if Gemini tries to fill defaults
  const missing = [];
  for (const a of actions) {
    if (a.type === "CREATE_SKU") {
      for (const field of ["sku", "name", "category", "qty", "unit_price", "reorder_level"]) {
        if (a[field] === undefined || a[field] === null || String(a[field]).trim() === "") {
          missing.push(`${field} (for CREATE ${a.sku || "new SKU"})`);
        }
      }
    } else if (a.type === "UPDATE_SKU") {
      if (!a.sku) missing.push("sku");
      const hasChange = ["name", "category", "qty", "reorder_level", "unit_price"].some(
        (f) => a[f] !== undefined && a[f] !== null && String(a[f]).trim() !== ""
      );
      if (!hasChange) missing.push("at least one field to update (name, category, qty, reorder_level, unit_price)");
    } else if (a.type === "DELTA_STOCK") {
      if (!a.sku) missing.push("sku");
      if (a.delta === undefined || a.delta === null || Number.isNaN(Number(a.delta)) || Number(a.delta) === 0) {
        missing.push("delta quantity (e.g. +10 or -2)");
      }
    } else if (a.type === "DELETE_SKU") {
      if (!a.sku) missing.push("sku");
      const exists = (inventory || []).some(
        (item) => String(item.sku || "").toUpperCase() === String(a.sku || "").toUpperCase()
      );
      if (a.sku && !exists) missing.push(`valid existing SKU (${a.sku} not found in DB)`);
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
      sources,
    };
  }

  return {
    mode: plan.mode || "QUERY",
    missingFields: plan.missingFields || [],
    title: plan.title || question,
    statement: plan.statement || "",
    amount: Number(plan.amount || 0),
    actions: plan.mode === "ACTION" ? actions : [],
    sources,
  };
}

export async function extractInvoiceFromFile(buffer, mimeType) {
  const base64 = buffer.toString("base64");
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

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: [
      { inlineData: { data: base64, mimeType } },
      { text: prompt },
    ],
    config: { responseMimeType: "application/json" },
  });

  const parsed = JSON.parse(response.text);

  const enrichedItems = [];
  for (const item of parsed.items ?? []) {
    const skuCode = String(item.sku || "").trim().toUpperCase();
    let currentQty = 0;
    let exists = false;
    try {
      const inv = await callMcpTool("mcp/inventory.js", "check_sku_qty", { sku: skuCode });
      exists = Boolean(inv?.found);
      currentQty = exists ? Number(inv?.qty ?? 0) : 0;
    } catch {
      exists = false;
      currentQty = 0;
    }
    enrichedItems.push({
      ...item,
      sku: skuCode,
      exists,
      currentQty,
      afterQty: currentQty + Number(item.qtyDelta ?? 0),
    });
  }

  return { ...parsed, items: enrichedItems };
}