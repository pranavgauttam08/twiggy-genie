/** Small HTTP client for driving Genie end to end, used by the eval script and tests. */
export interface TurnResult {
  reply: string;
  events: any[];
  preview?: any;
  order?: any;
  stats?: any;
}

export async function evalToken(base: string, profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
  if (!res.ok) throw new Error(`eval token: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

export async function api<T = any>(base: string, token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${base}/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...init.headers },
  });
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error((body as any).error?.message ?? res.statusText), { status: res.status, body });
  return body as T;
}

export async function chat(base: string, token: string, message: string, chatId = "eval"): Promise<TurnResult> {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message, chat_id: chatId }),
  });
  if (!res.ok) throw new Error(`chat: ${res.status} ${await res.text()}`);
  const events = (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
  let reply = "";
  for (const e of events) {
    if (e.type === "text") reply += e.delta;
    if (e.type === "replace") reply = e.text;
    if (e.type === "error") throw new Error(e.message);
  }
  return {
    reply,
    events,
    preview: events.find((e) => e.type === "preview")?.preview,
    order: events.find((e) => e.type === "order")?.order,
    stats: events.find((e) => e.type === "done")?.stats,
  };
}
