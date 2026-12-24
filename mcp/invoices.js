import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ordsRequest } from "../db.js";

const server = new McpServer({ name: "invoices-server", version: "1.0.0" });

server.tool("get_invoice_summary", "Returns all invoices stored in Oracle AI DB.", async () => {
  const data = await ordsRequest("/sf_invoices/");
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
    const created = await ordsRequest("/sf_invoices/", {
      method: "POST",
      body: {
        invoice_no: inv.invoice_no,
        vendor: inv.vendor,
        total_amount: inv.total_amount,
        status: inv.status,
        due_date: inv.due_date ? `${inv.due_date}T00:00:00Z` : null,
      },
    });
    return { content: [{ type: "text", text: JSON.stringify(created) }] };
  }
);

await server.connect(new StdioServerTransport());