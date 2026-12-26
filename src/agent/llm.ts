import Anthropic from "@anthropic-ai/sdk";
import type { Intent } from "./intent.ts";

export interface ToolDef { name: string; description: string; schema: Record<string, unknown> }
export interface ToolCall { id: string; name: string; args: Record<string, unknown> }
export interface ToolResult { id: string; name: string; content: string; isError: boolean; data?: any }
export type Msg =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; raw?: unknown }
  | { role: "tool"; results: ToolResult[] };

export interface TurnContext { intent: Intent; budget: number; maxTotal?: number }
export interface LlmRequest {
  system: string;
  messages: Msg[];
  tools: ToolDef[];
  onText: (delta: string) => void;
  context: TurnContext;
}
export interface LlmResponse {
  text: string;
  toolCalls: ToolCall[];
  raw?: unknown;
  usage: { input: number; output: number };
}
export interface LlmProvider {
  name: string;
  model: string;
  /** USD per million tokens, used for the cost figure in evals. */
  price: { input: number; output: number };
  complete(req: LlmRequest): Promise<LlmResponse>;
}

const override = (p: { input: number; output: number }) => ({
  input: Number(process.env.LLM_PRICE_IN ?? p.input),
  output: Number(process.env.LLM_PRICE_OUT ?? p.output),
});

const ANTHROPIC_PRICES: Record<string, { input: number; output: number }> = {
  "claude-opus-5-6": { input: 4, output: 20 },
  "claude-sonnet-5-6": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

function anthropicProvider(model: string): LlmProvider {
  const client = new Anthropic();
  return {
    name: "anthropic",
    model,
    price: override(ANTHROPIC_PRICES[model] ?? { input: 4, output: 20 }),
    async complete(req) {
      const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => {
        if (m.role === "user") return { role: "user", content: m.content };
        if (m.role === "tool")
          return { role: "user", content: m.results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.content, is_error: r.isError })) };
        // Replay the raw blocks (including thinking) unchanged within a turn.
        return { role: "assistant", content: (m.raw as Anthropic.Beta.BetaContentBlockParam[] | undefined) ?? (m.content || "(done)") };
      });
      const stream = client.beta.messages.stream({
        model,
        max_tokens: 16000,
        system: req.system,
        messages,
        tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true })),
        output_config: { effort: "low" },
        cache_control: { type: "ephemeral" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      stream.on("text", req.onText);
      const res = await stream.finalMessage();
      const usage = {
        input: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0),
        output: res.usage.output_tokens,
      };
      const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      // Tool calls are only run when the turn ended cleanly asking for them.
      const toolCalls = res.stop_reason === "tool_use"
        ? res.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, args: (b.input ?? {}) as Record<string, unknown> }] : []))
        : [];
      return { text: res.stop_reason === "refusal" ? "Sorry, I can't help with that request." : text, toolCalls, raw: res.content, usage };
    },
  };
}

const OPENAI_PRICES: Record<string, { input: number; output: number }> = {
  "gpt-5.4-mini": { input: 0.75, output: 4.5 },
  "gpt-6-luna": { input: 0.1, output: 0.5 },
};

/** OpenAI, Gemini, Groq and OpenRouter all expose the OpenAI chat-completions protocol. */
function openAiCompatible(name: string, baseUrl: string, apiKey: string, model: string, price = { input: 0, output: 0 }): LlmProvider {
  return {
    name,
    model,
    price: override(price),
    async complete(req) {
      const url = `${process.env.LLM_BASE_URL || baseUrl}/chat/completions`;
      const messages: any[] = [{ role: "system", content: req.system }];
      for (const m of req.messages) {
        if (m.role === "user") messages.push({ role: "user", content: m.content });
        else if (m.role === "tool")
          for (const r of m.results) messages.push({ role: "tool", tool_call_id: r.id, content: r.content });
        else messages.push({ role: "assistant", content: m.content || null, ...(m.raw ? { tool_calls: m.raw } : {}) });
      }
      const body = JSON.stringify({
        model,
        messages,
        tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })),
        stream: true,
        stream_options: { include_usage: true },
        // OpenAI's reasoning models reject a temperature setting.
        ...(name === "openai" ? {} : { temperature: 0.2 }),
        // gpt-6 models only accept function tools on this endpoint with reasoning switched off.
        ...(name === "openai" && model.startsWith("gpt-6") ? { reasoning_effort: "none" } : {}),
      });
      let res: Response;
      for (let attempt = 0; ; attempt++) {
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body,
          signal: AbortSignal.timeout(60_000),
        });
        if (res.ok) break;
        if ((res.status === 429 || res.status >= 500) && attempt < 3) {
          const wait = Number(res.headers.get("retry-after")) || 2 ** (attempt + 1);
          await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000));
          continue;
        }
        throw new Error(`${name} API ${res.status}: ${(await res.text()).slice(0, 300)}`);
      }

      let text = "";
      const calls: any[] = [];
      const usage = { input: 0, output: 0 };
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of res.body as any) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          const json = JSON.parse(data);
          if (json.usage) {
            usage.input = json.usage.prompt_tokens ?? usage.input;
            usage.output = json.usage.completion_tokens ?? usage.output;
          }
          const delta = json.choices?.[0]?.delta;
          if (!delta) continue;
          if (delta.content) {
            text += delta.content;
            req.onText(delta.content);
          }
          for (const tc of delta.tool_calls ?? []) {
            const i = tc.index ?? calls.length;
            const call = (calls[i] ??= { id: tc.id ?? `call_${Date.now()}_${i}`, type: "function", function: { name: "", arguments: "" } });
            // Keep provider extras (Gemini thought signatures) so they can be replayed.
            const { index: _i, function: fn, ...extra } = tc;
            Object.assign(call, extra, { id: tc.id ?? call.id, type: "function" });
            if (fn?.name) call.function.name = fn.name;
            if (fn?.arguments) call.function.arguments += fn.arguments;
          }
        }
      }
      const raw = calls.filter(Boolean);
      const toolCalls = raw.map((c) => {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(c.function.arguments || "{}"); } catch { /* the MCP schema rejects it */ }
        return { id: c.id as string, name: c.function.name as string, args };
      });
      return { text, toolCalls, raw: raw.length ? raw : undefined, usage };
    },
  };
}

/** Pick a provider from the environment. Returns null when no key is configured. */
export function llmFromEnv(): LlmProvider | null {
  const env = process.env;
  const provider = env.LLM_PROVIDER
    || (env.OPENAI_API_KEY ? "openai" : env.ANTHROPIC_API_KEY ? "anthropic" : env.GEMINI_API_KEY ? "gemini" : env.GROQ_API_KEY ? "groq" : env.OPENROUTER_API_KEY ? "openrouter" : "rules");
  switch (provider) {
    case "anthropic":
      return anthropicProvider(env.LLM_MODEL || "claude-opus-5-6");
    case "openai": {
      const model = env.LLM_MODEL || "gpt-6-luna";
      return openAiCompatible("openai", "https://api.openai.com/v1", env.OPENAI_API_KEY ?? "", model, OPENAI_PRICES[model]);
    }
    case "gemini":
      return openAiCompatible("gemini", "https://generativelanguage.googleapis.com/v1beta/openai", env.GEMINI_API_KEY ?? "", env.LLM_MODEL || "gemini-flash-latest");
    case "groq":
      return openAiCompatible("groq", "https://api.groq.com/openai/v1", env.GROQ_API_KEY ?? "", env.LLM_MODEL || "openai/gpt-oss-120b");
    case "openrouter":
      return openAiCompatible("openrouter", "https://openrouter.ai/api/v1", env.OPENROUTER_API_KEY ?? "", env.LLM_MODEL || "openrouter/auto");
    default:
      return null;
  }
}
