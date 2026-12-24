import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { tools } from "./commerce.ts";
import { Rule } from "./db.ts";

export async function handleMcp(req: Request, res: Response, uid: string) {
  if (req.method !== "POST") {
    res.set("Allow", "POST").sendStatus(405);
    return;
  }
  const server = new McpServer({ name: "twiggy", version: "1.0.0" });
  for (const [name, tool] of Object.entries(tools)) {
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
      },
      async (args: unknown) => {
        try {
          const data = await tool.execute(uid, args);
          return {
            structuredContent: data,
            content: [{ type: "text" as const, text: JSON.stringify(data) }],
          };
        } catch (err) {
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: err instanceof Rule ? err.message : "Invalid request.",
              },
            ],
          };
        }
      },
    );
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.once("close", () => {
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
