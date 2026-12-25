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
You are StoreFlow AI, a task-specific store operations assistant backed by Oracle Autonomous AI DB.
Currency is ALWAYS Indian Rupees (₹), NEVER dollars ($).

User message: "${question}"

Decide if the user is asking for:
- "QUERY": asking a question, count, filter, summary, or briefing (read-only). Answer ONLY what the user asked—do NOT force a generic executive summary unless they asked for a briefing/summary.
- "ACTION": asking to CREATE a new SKU, UPDATE a SKU, INCREASE/DECREASE stock, or DELETE a SKU.

Return STRICT JSON with this exact shape:
{
  "mode": "QUERY" | "ACTION",
  "title": "Short title for approval request (only if mode=ACTION)",
  "statement": "Concise direct answer (for QUERY) or summary of what will be queued for approval (for ACTION)",
  "amount": 0,
  "actions": [
    {
      "type": "CREATE_SKU" | "UPDATE_SKU" | "DELTA_STOCK" | "DELETE_SKU",
      "sku": "SKU-1100",
      "name": "optional product name",
      "category": "optional category",
      "qty": 10,
      "delta": 10,
      "reorder_level": 10,
      "unit_price": 0
    }
  ]
}

Rules for ACTION:
- Always uppercase sku.
- For creating a new SKU use "CREATE_SKU" with qty, category, name (infer a clean name if omitted), reorder_level (default 10), unit_price (default 0).
- For adding/removing stock on an existing SKU use "DELTA_STOCK" with signed "delta" (positive to add, negative to deduct).
- For editing name/category/price/reorder/exact qty use "UPDATE_SKU".
- For deleting a SKU use "DELETE_SKU".
- If mode is "QUERY", return "actions": [].

Live Oracle MCP Data:
${JSON.stringify(sources, null, 2)}
`;

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: prompt,
    config: { responseMimeType: "application/json" },
  });

  const plan = JSON.parse(response.text);
  return {
    mode: plan.mode || "QUERY",
    title: plan.title || question,
    statement: plan.statement || "",
    amount: Number(plan.amount || 0),
    actions: Array.isArray(plan.actions) ? plan.actions : [],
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

  // Enrich each line item with live Oracle AI DB stock quantity (detect new SKUs too)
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