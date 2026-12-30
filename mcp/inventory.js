import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ordsRequest } from "../db.js";

const server = new McpServer({ name: "inventory-server", version: "1.0.0" });

server.tool("get_stock_levels", "Returns all store SKUs and quantities.", async () => {
  const data = await ordsRequest("/sf_inventory/?limit=1000");
  return { content: [{ type: "text", text: JSON.stringify(data.items ?? []) }] };
});

server.tool(
  "check_sku_qty",
  "Checks live available quantity for one SKU. Returns found=false if missing.",
  { sku: z.string() },
  async ({ sku }) => {
    const code = sku.trim().toUpperCase();
    try {
      const item = await ordsRequest(`/sf_inventory/${encodeURIComponent(code)}`);
      return { content: [{ type: "text", text: JSON.stringify({ ...item, found: true }) }] };
    } catch (err) {
      if (err?.status === 404) {
        return { content: [{ type: "text", text: JSON.stringify({ sku: code, qty: 0, found: false }) }] };
      }
      throw err;
    }
  }
);

server.tool(
  "create_sku",
  "Creates a new SKU in Oracle AI DB.",
  {
    sku: z.string(),
    name: z.string().optional(),
    category: z.string().optional(),
    qty: z.number().default(0),
    reorder_level: z.number().default(10),
    unit_price: z.number().default(0),
  },
  async (input) => {
    const code = input.sku.trim().toUpperCase();
    const body = {
      sku: code,
      name: (input.name || `${input.category || "Store"} Item (${code})`).trim(),
      category: (input.category || "General").trim(),
      qty: Math.max(0, Number(input.qty || 0)),
      reorder_level: Math.max(0, Number(input.reorder_level ?? 10)),
      unit_price: Math.max(0, Number(input.unit_price || 0)),
    };
    const created = await ordsRequest("/sf_inventory/", { method: "POST", body });
    return { content: [{ type: "text", text: JSON.stringify({ ...body, ...created, created: true }) }] };
  }
);

server.tool(
  "update_sku",
  "Updates fields of an existing SKU in Oracle AI DB.",
  {
    sku: z.string(),
    name: z.string().optional(),
    category: z.string().optional(),
    qty: z.number().optional(),
    reorder_level: z.number().optional(),
    unit_price: z.number().optional(),
  },
  async (input) => {
    const code = input.sku.trim().toUpperCase();
    const key = encodeURIComponent(code);
    const current = await ordsRequest(`/sf_inventory/${key}`);
    const updated = {
      sku: current.sku,
      name: input.name !== undefined && input.name !== "" ? input.name : current.name,
      category: input.category !== undefined && input.category !== "" ? input.category : current.category,
      qty: input.qty !== undefined ? Math.max(0, Number(input.qty)) : Number(current.qty || 0),
      reorder_level: input.reorder_level !== undefined ? Math.max(0, Number(input.reorder_level)) : Number(current.reorder_level || 10),
      unit_price: input.unit_price !== undefined ? Math.max(0, Number(input.unit_price)) : Number(current.unit_price || 0),
    };
    await ordsRequest(`/sf_inventory/${key}`, { method: "PUT", body: updated });
    return { content: [{ type: "text", text: JSON.stringify({ ...updated, updated: true }) }] };
  }
);

server.tool(
  "delete_sku",
  "Deletes a SKU from Oracle AI DB.",
  { sku: z.string() },
  async ({ sku }) => {
    const code = sku.trim().toUpperCase();
    await ordsRequest(`/sf_inventory/${encodeURIComponent(code)}`, { method: "DELETE" });
    return { content: [{ type: "text", text: JSON.stringify({ sku: code, deleted: true }) }] };
  }
);

server.tool(
  "apply_stock_delta",
  "Adds or subtracts stock for a SKU. Auto-creates the SKU if missing and delta > 0.",
  {
    sku: z.string(),
    delta: z.number(),
    name: z.string().optional(),
    category: z.string().optional(),
    reorder_level: z.number().optional(),
    unit_price: z.number().optional(),
  },
  async ({ sku, delta, name, category, reorder_level, unit_price }) => {
    const code = sku.trim().toUpperCase();
    const key = encodeURIComponent(code);
    let current = null;
    try {
      current = await ordsRequest(`/sf_inventory/${key}`);
    } catch (err) {
      if (err?.status === 404) {
        current = null;
      } else {
        throw err;
      }
    }

    if (!current) {
      if (Number(delta) <= 0) {
        throw new Error(`SKU ${code} does not exist in Oracle DB.`);
      }
      const created = {
        sku: code,
        name: (name || `${category || "Invoice"} Item (${code})`).trim(),
        category: (category || "General").trim(),
        qty: Math.max(0, Number(delta)),
        reorder_level: Number(reorder_level ?? 10),
        unit_price: Number(unit_price ?? 0),
      };
      await ordsRequest("/sf_inventory/", { method: "POST", body: created });
      return { content: [{ type: "text", text: JSON.stringify({ ...created, previous_qty: 0, delta, auto_created: true }) }] };
    }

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