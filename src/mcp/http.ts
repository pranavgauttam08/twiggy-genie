import type { Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Db } from "../db/db.ts";
import { authenticate } from "../domain/auth.ts";
import { buildMcpServer } from "./server.ts";

export const bearer = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];

/** Stateless Streamable HTTP. Bearer token only (no cookies), so browsers cannot be tricked into calls. */
export function mcpHandler(db: Db) {
  return async (req: Request, res: Response) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, mcp-protocol-version, mcp-session-id");
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
    res.setHeader("Access-Control-Expose-Headers", "mcp-session-id, WWW-Authenticate");
    if (req.method === "OPTIONS") return void res.status(204).end();

    const principal = await authenticate(db, bearer(req));
    if (!principal) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy", error="invalid_token"');
      return void res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Missing or invalid bearer token" }, id: null });
    }
    if (req.method !== "POST")
      return void res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });

    const server = buildMcpServer(db, principal.userId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}
