import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { evalToken } from "../evals/client.ts";
import type { LlmProvider } from "../src/agent/llm.ts";
import { startServer } from "../src/server.ts";

const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8"));
export const dishes: any[] = load("dishes.json");
export const restaurants: any[] = load("restaurants.json");

/** An open restaurant's dish in a city matching a predicate. */
export function findDish(city: string, pred: (d: any, r: any) => boolean): any {
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  const d = dishes.find((x) => {
    const r = byId.get(x.restaurant_id);
    return r.city === city && r.is_open && pred(x, r);
  });
  if (!d) throw new Error("fixture dish not found");
  return d;
}

export const boot = (llm: LlmProvider | null = null) => startServer({ port: 0, dataDir: "memory://", databaseUrl: "", llm });

export async function mcpUser(base: string, profile: Record<string, unknown>) {
  const token = await evalToken(base, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500, ...profile });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    const text = res.content[0].text;
    let data: any;
    try { data = JSON.parse(text); } catch { data = { error: { code: "INVALID_ARGUMENTS", message: text } }; }
    return { ok: !res.isError, data, code: data?.error?.code as string | undefined };
  };
  return { token, client, call };
}
