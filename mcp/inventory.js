import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ordsRequest } from "../db.js";

const server = new McpServer({ name: "inventory-server", version: "1.0.0" });

server.tool("get_stock_levels", "Returns all store SKUs and quantities.", async () => {
  const data = await ordsRequest("/sf_inventory/");
  return { content: [{ type: "text", text: JSON.stringify(data.items ?? []) }] };
});

server.tool(
  "check_sku_qty",
  "Checks live available quantity for one SKU.",
  { sku: z.string() },
  async ({ sku }) => {
    const item = await ordsRequest(`/sf_inventory/${encodeURIComponent(sku.toUpperCase())}`);
    return { content: [{ type: "text", text: JSON.stringify(item) }] };
  }
);

server.tool(
  "apply_stock_delta",
  "Adds or subtracts stock quantity for a SKU in Oracle AI DB.",
  { sku: z.string(), delta: z.number() },
  async ({ sku, delta }) => {
    const key = encodeURIComponent(sku.toUpperCase());
    const current = await ordsRequest(`/sf_inventory/${key}`);
    const newQty = Math.max(0, Number(current.qty || 0) + Number(delta));
    const updated = {
      sku: current.sku,
      name: current.name,
      category: current.category,
      qty: newQty,
      reorder_level: current.reorder_level,
      unit_price: current.unit_price,
    };
    await ordsRequest(`/sf_inventory/${key}`, { method: "PUT", body: updated });
    return { content: [{ type: "text", text: JSON.stringify({ ...updated, previous_qty: current.qty, delta }) }] };
  }
);

await server.connect(new StdioServerTransport());