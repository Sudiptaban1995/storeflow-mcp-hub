import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ordsRequest } from "../db.js";

const server = new McpServer({ name: "approvals-server", version: "1.0.0" });

server.tool("list_requests", "Lists all approval requests for the tracker and queue.", async () => {
  const data = await ordsRequest("/sf_approval_requests/?limit=1000");
  return { content: [{ type: "text", text: JSON.stringify(data.items ?? []) }] };
});

server.tool(
  "create_approval",
  "Creates a new PENDING approval request.",
  {
    token: z.string(),
    requested_by: z.string(),
    title: z.string(),
    target_server: z.string(),
    target_tool: z.string(),
    payload_json: z.string(),
    amount: z.number().default(0),
  },
  async (req) => {
    const created = await ordsRequest("/sf_approval_requests/", {
      method: "POST",
      body: { ...req, status: "PENDING", stage: "MANAGER_REVIEW" },
    });
    return { content: [{ type: "text", text: JSON.stringify(created) }] };
  }
);

await server.connect(new StdioServerTransport());