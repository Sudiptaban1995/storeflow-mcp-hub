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
You are an executive store operations assistant. Combine live data from 3 MCP servers
backed by Oracle Autonomous AI DB into ONE crisp statement answering: "${question}".

Structure:
1. Snapshot (total SKUs/units, low-stock SKUs, overdue invoices, pending approvals)
2. Top 2 Urgent Actions Today (mention exact SKU codes & quantities)
3. One-line Health Verdict

Live MCP Data:
${JSON.stringify(sources, null, 2)}
`;

  const response = await ai.models.generateContent({
    model: "gemini-3.5-flash-lite",
    contents: prompt,
  });

  return { statement: response.text, sources };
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
    { "sku": "SKU-101", "qtyDelta": 10, "unitCost": 980 }
  ]
}
Match SKU codes to SKU-101..SKU-107 whenever possible. Return JSON only.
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

  // Enrich each line item with live Oracle AI DB stock quantity
  const enrichedItems = [];
  for (const item of parsed.items ?? []) {
    let currentQty = 0;
    try {
      const inv = await callMcpTool("mcp/inventory.js", "check_sku_qty", { sku: item.sku });
      currentQty = Number(inv?.qty ?? 0);
    } catch {
      currentQty = 0;
    }
    enrichedItems.push({
      ...item,
      currentQty,
      afterQty: currentQty + Number(item.qtyDelta ?? 0),
    });
  }

  return { ...parsed, items: enrichedItems };
}