import type { AddressInfo } from "node:net";
import { llmFromEnv, type LlmProvider } from "./agent/llm.ts";
import { config } from "./config.ts";
import { openDb } from "./db/db.ts";
import { seedDemoUsers } from "./db/demo.ts";
import { seed } from "./db/seed.ts";
import { startSimulator } from "./domain/orders.ts";
import { createApp } from "./http/app.ts";

export async function startServer(opts: { port?: number; dataDir?: string; databaseUrl?: string; llm?: LlmProvider | null } = {}) {
  const db = await openDb({ dir: opts.dataDir, url: opts.databaseUrl });
  await seed(db);
  await seedDemoUsers(db);
  let port = opts.port ?? config.port;
  const llm = opts.llm === undefined ? llmFromEnv() : opts.llm;
  const app = createApp(db, llm, () => `http://127.0.0.1:${port}`);
  const server = app.listen(port);
  await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
  port = (server.address() as AddressInfo).port;
  const stopSimulator = startSimulator(db);
  return {
    db,
    url: `http://127.0.0.1:${port}`,
    llm,
    async close() {
      stopSimulator();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await db.close();
    },
  };
}

if (process.argv[1]?.endsWith("server.ts")) {
  const s = await startServer();
  console.log(`Twiggy Genie on ${s.url}  (MCP at ${s.url}/mcp, agent: ${s.llm ? `${s.llm.name} ${s.llm.model}` : "deterministic planner"})`);
}
