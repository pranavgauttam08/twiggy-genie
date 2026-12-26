import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { api, rupees, streamChat } from "../api.ts";

interface Tool { id: string; name: string; args: unknown; ok?: boolean; summary?: string; ms?: number }
interface Message { id: number; role: "user" | "genie" | "note"; text: string; tools: Tool[]; preview?: any; stats?: any }

let nextId = 1;
const chatId = () => {
  let id = sessionStorage.getItem("chat");
  if (!id) sessionStorage.setItem("chat", (id = crypto.randomUUID()));
  return id;
};

/** Renders **bold** and line breaks only; model output is never treated as HTML. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {line.split(/\*\*(.+?)\*\*/g).map((part, j) => (j % 2 ? <b key={j}>{part}</b> : part))}
        </Fragment>
      ))}
    </>
  );
}

const SpeechRecognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
const speak = (text: string) => {
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[*•✅]/g, "").replace(/₹/g, " rupees "));
  u.lang = "en-IN";
  speechSynthesis.speak(u);
};

export function Chat({ outbox, liveNote, onTurnDone, city }: {
  outbox: { text: string; n: number } | null;
  liveNote: { text: string; n: number } | null;
  onTurnDone: () => void;
  city: string;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voice, setVoice] = useState(false);
  const [ideas, setIdeas] = useState<any>(null);
  const [usual, setUsual] = useState<any>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    api("/suggestions").then(setIdeas, () => {});
    api("/usual").then((r) => setUsual(r.usuals[0] ?? null), () => {});
  }, [city]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);
  useEffect(() => { if (outbox) void send(outbox.text); }, [outbox?.n]);
  useEffect(() => {
    if (!liveNote) return;
    setMessages((m) => [...m, { id: nextId++, role: "note", text: liveNote.text, tools: [] }]);
    if (voice) speak(liveNote.text);
  }, [liveNote?.n]);

  async function send(text: string, spoken = voice) {
    text = text.trim();
    if (!text || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setInput("");
    const id = nextId++;
    const reply = nextId++;
    setMessages((m) => [...m, { id, role: "user", text, tools: [] }, { id: reply, role: "genie", text: "", tools: [] }]);
    const patch = (fn: (msg: Message) => Message) => setMessages((all) => all.map((m) => (m.id === reply ? fn(m) : m)));
    let full = "";
    try {
      await streamChat(text, chatId(), (e) => {
        if (e.type === "text") { full += e.delta; patch((m) => ({ ...m, text: full })); }
        else if (e.type === "replace") { full = e.text; patch((m) => ({ ...m, text: full })); }
        else if (e.type === "tool_start") patch((m) => ({ ...m, tools: [...m.tools, e] }));
        else if (e.type === "tool_end") patch((m) => ({ ...m, tools: m.tools.map((t) => (t.id === e.id ? { ...t, ...e, args: t.args } : t)) }));
        else if (e.type === "preview") patch((m) => ({ ...m, preview: e.preview }));
        else if (e.type === "done") patch((m) => ({ ...m, stats: e.stats }));
        else if (e.type === "error") patch((m) => ({ ...m, text: e.message }));
      });
      if (spoken && full) speak(full);
    } catch (err) {
      patch((m) => ({ ...m, text: (err as Error).message }));
    } finally {
      busyRef.current = false;
      setBusy(false);
      onTurnDone();
    }
  }

  function listen() {
    const rec = new SpeechRecognition();
    rec.lang = "en-IN";
    rec.interimResults = true;
    setListening(true);
    setVoice(true);
    speechSynthesis.cancel();
    rec.onresult = (e: any) => {
      const result = e.results[e.results.length - 1];
      setInput(result[0].transcript);
      if (result.isFinal) void send(result[0].transcript, true);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.start();
  }

  const lastPreview = [...messages].reverse().find((m) => m.role !== "note");

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages">
        {messages.length === 0 && (
          <div className="empty">
            <h2>What are you craving?</h2>
            <div className="starters">
              {usual && <button className="primary" onClick={() => send(`My usual from ${usual.restaurant_name}`)}>Your usual from {usual.restaurant_name}?</button>}
              {["Something spicy under ₹300 in 30 minutes", "Get me a light lunch", "A dessert under ₹150", "Kuch teekha khana hai", "My usual"].map((s) => (
                <button key={s} onClick={() => send(s)}>{s}</button>
              ))}
            </div>
            {ideas?.dishes?.length > 0 && (
              <div className="ideas">
                <h3>{ideas.title} in {ideas.city}{ideas.weather ? ` · ${ideas.weather.temp}°C${ideas.weather.raining ? ", raining" : ""}` : ""}</h3>
                {ideas.dishes.map((d: any) => (
                  <button key={d.dish_id} onClick={() => send(`Add ${d.name.replace(/ \(.*\)$/, "")} from ${d.restaurant_name}`)}>
                    <b>{d.name}</b><span>{d.restaurant_name} · {rupees(d.price)} · {d.eta_minutes} min</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.tools.length > 0 && (
              <details className="trace">
                <summary>{m.tools.map((t) => <code key={t.id} className={t.ok === false ? "bad" : ""}>{t.name}</code>)}</summary>
                <ol>
                  {m.tools.map((t) => (
                    <li key={t.id}>
                      <code>{t.name}({JSON.stringify(t.args)})</code>
                      <span>{t.ok === undefined ? "running…" : `${t.ok ? "✓" : "✗"} ${t.summary} · ${t.ms} ms`}</span>
                    </li>
                  ))}
                </ol>
                {m.stats && <p className="stats">{m.stats.fallback ? "LLM unavailable, used planner" : m.stats.model} · {(m.stats.latency_ms / 1000).toFixed(1)} s</p>}
              </details>
            )}
            {(m.text || m.role !== "genie") && (
              <div className="bubble"><Rich text={m.preview ? m.text.replace(/\*\*Order preview:[\s\S]*$/, "").trim() || "Here's your order. Check it before I place it." : m.text} /></div>
            )}
            {m.role === "genie" && !m.text && busy && <div className="typing" aria-label="Genie is working"><i /><i /><i /></div>}
            {m.preview && (
              <div className="preview">
                <h4>{m.preview.restaurant_name}</h4>
                {m.preview.items.map((i: any) => (
                  <div key={i.dish_id + i.added_by} className="line"><span>{i.quantity} × {i.name}{i.added_by && <em> ({i.added_by})</em>}</span><span>{rupees(i.line_total)}</span></div>
                ))}
                <div className="line total"><span>Total</span><span>{rupees(m.preview.total)}</span></div>
                <p>~{m.preview.eta_minutes} min to {m.preview.deliver_to}</p>
                {m.preview.requires_high_value_ack && <p className="warn">Above ₹2,000: you'll be asked to confirm twice.</p>}
                {m.preview.over_default_budget && <p className="warn">Above your usual budget.</p>}
                {lastPreview?.id === m.id && !busy && (
                  <div className="row">
                    <button className="primary" onClick={() => send("yes")}>Yes, place order</button>
                    <button className="ghost" onClick={() => send("no")}>Not now</button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); void send(input); }}>
        {SpeechRecognition && (
          <button type="button" className={`icon ${listening ? "live" : ""}`} onClick={listen} disabled={busy} aria-label="Speak your order" title="Speak your order">🎤</button>
        )}
        <button type="button" className={`icon ${voice ? "on" : ""}`} onClick={() => { setVoice(!voice); speechSynthesis.cancel(); }}
          aria-pressed={voice} title="Read replies aloud">{voice ? "🔊" : "🔈"}</button>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={listening ? "Listening…" : "Order in English or Hinglish…"} maxLength={1000} aria-label="Message" />
        <button className="primary" disabled={busy || !input.trim()}>Send</button>
      </form>
    </section>
  );
}
