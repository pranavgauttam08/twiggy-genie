/** Both model adapters, run through the whole agent against a local fake of each provider's API. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { api, chat, evalToken } from "../evals/client.ts";
import { llmFromEnv } from "../src/agent/llm.ts";
import { boot } from "./helpers.ts";

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });

async function fakeApi(replies: string[]) {
  const bodies: any[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      bodies.push(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(replies[bodies.length - 1]);
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  return { bodies, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

async function order(replies: string[], env: Record<string, string>) {
  const fake = await fakeApi(replies);
  Object.assign(process.env, env, env.LLM_PROVIDER === "anthropic" ? { ANTHROPIC_BASE_URL: fake.url } : { LLM_BASE_URL: fake.url });
  const server = await boot(llmFromEnv());
  try {
    const token = await evalToken(server.url, { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    const turn = await chat(server.url, token, "a dosa please");
    return { turn, cart: await api(server.url, token, "/cart"), bodies: fake.bodies };
  } finally {
    await server.close();
    fake.close();
  }
}

describe("OpenAI-compatible providers (Gemini, Groq, OpenRouter)", () => {
  const sse = (...chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";

  it("assembles streamed tool calls, keeps provider extras and reports usage", async () => {
    const { turn, cart, bodies } = await order(
      [
        sse(
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", extra_content: { sig: "abc" }, function: { name: "add_to_cart", arguments: "{\"dish_" } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "id\":\"D0001\"}" } }] } }] },
          { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } },
        ),
        sse({ choices: [{ delta: { content: "Added a dosa." } }] }, { choices: [], usage: { prompt_tokens: 120, completion_tokens: 5 } }),
      ],
      { LLM_PROVIDER: "gemini", GEMINI_API_KEY: "test-key" },
    );
    expect(cart.items[0].dish_id).toBe("D0001");
    expect(turn.reply).toContain("Added a dosa.");
    expect(turn.preview.total).toBe(343);
    expect(turn.stats).toMatchObject({ input_tokens: 220, output_tokens: 15, fallback: false });
    const replayed = bodies[1].messages.find((m: any) => m.tool_calls);
    expect(replayed.tool_calls[0].extra_content).toEqual({ sig: "abc" });
    expect(bodies[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
  });
});

describe("Anthropic provider", () => {
  const events = (list: any[]) => list.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const message = (blocks: { block: any; delta?: any }[], stop: string) =>
    events([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } },
      ...blocks.flatMap(({ block, delta }, index) => [
        { type: "content_block_start", index, content_block: block },
        ...(delta ? [{ type: "content_block_delta", index, delta }] : []),
        { type: "content_block_stop", index },
      ]),
      { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } },
      { type: "message_stop" },
    ]);

  it("runs a tool loop and replays the assistant blocks unchanged", async () => {
    const { turn, cart, bodies } = await order(
      [
        message([{ block: { type: "tool_use", id: "toolu_1", name: "add_to_cart", input: {} }, delta: { type: "input_json_delta", partial_json: "{\"dish_id\":\"D0001\"}" } }], "tool_use"),
        message([{ block: { type: "text", text: "" }, delta: { type: "text_delta", text: "Added a dosa." } }], "end_turn"),
      ],
      { LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "test-key" },
    );
    expect(cart.items[0].dish_id).toBe("D0001");
    expect(turn.reply).toContain("Added a dosa.");
    expect(turn.stats.fallback).toBe(false);
    expect(turn.stats.cost_usd).toBeGreaterThan(0);
    expect(bodies[0].model).toBe("claude-opus-5-6");
    expect(bodies[0].tools.map((t: any) => t.name)).not.toContain("place_order");
    expect(bodies[1].messages.at(-2).content[0]).toMatchObject({ type: "tool_use", id: "toolu_1" });
    expect(bodies[1].messages.at(-1).content[0]).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1" });
  });
});
