import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ordsRequest } from "../db.js";

const server = new McpServer({ name: "invoices-server", version: "1.0.0" });

server.tool("get_invoice_summary", "Returns all invoices stored in Oracle AI DB.", async () => {
  const data = await ordsRequest("/sf_invoices/?limit=1000");
  return { content: [{ type: "text", text: JSON.stringify(data.items ?? []) }] };
});

server.tool(
  "post_invoice",
  "Inserts a new approved vendor invoice into Oracle AI DB.",
  {
    invoice_no: z.string(),
    vendor: z.string(),
    total_amount: z.number(),
    status: z.string().default("PENDING"),
    due_date: z.string().optional(),
  },
  async (inv) => {
    let normalizedDue = null;
    if (inv.due_date) {
      const raw = String(inv.due_date).trim();
      normalizedDue = raw.includes("T") ? raw : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw;
    }
    const created = await ordsRequest("/sf_invoices/", {
      method: "POST",
      body: {
        invoice_no: inv.invoice_no,
        vendor: inv.vendor,
        total_amount: inv.total_amount,
        status: inv.status,
        due_date: normalizedDue,
      },
    });
    return { content: [{ type: "text", text: JSON.stringify(created) }] };
  }
);

server.tool(
  "mark_invoice_paid",
  "Marks an existing vendor invoice as PAID in Oracle AI DB.",
  {
    id: z.number(),
    payment_ref: z.string().optional(),
  },
  async ({ id }) => {
    const key = encodeURIComponent(id);
    const current = await ordsRequest(`/sf_invoices/${key}`);
    const updated = {
      id: current.id,
      invoice_no: current.invoice_no,
      vendor: current.vendor,
      total_amount: current.total_amount,
      status: "PAID",
      due_date: current.due_date ?? null,
    };
    await ordsRequest(`/sf_invoices/${key}`, { method: "PUT", body: updated });
    return { content: [{ type: "text", text: JSON.stringify({ ...updated, paid: true }) }] };
  }
);

await server.connect(new StdioServerTransport());