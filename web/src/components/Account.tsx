import { useState, type FormEvent, type ReactNode } from "react";
import { ALLERGENS, CITIES, DIETS, api, label, type Profile } from "../api.ts";

interface Food { diet: string; allergens: string[]; city: string; budget: number; address: string; lat?: number; lng?: number }

function FoodFields({ value, set }: { value: Food; set: (f: Food) => void }) {
  return (
    <>
      <div className="row">
        <label>City
          <select value={value.city} onChange={(e) => set({ ...value, city: e.target.value, lat: undefined, lng: undefined })}>
            {CITIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label>Diet
          <select value={value.diet} onChange={(e) => set({ ...value, diet: e.target.value })}>
            {DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label>Usual budget (₹)
          <input type="number" min={50} max={100000} value={value.budget} onChange={(e) => set({ ...value, budget: Number(e.target.value) })} />
        </label>
      </div>
      <label>Delivery address
        <input value={value.address} maxLength={300} placeholder="Flat, street, area" onChange={(e) => set({ ...value, address: e.target.value })} />
      </label>
      <button type="button" className="link" onClick={() => navigator.geolocation?.getCurrentPosition(
        (p) => set({ ...value, lat: p.coords.latitude, lng: p.coords.longitude }))}>
        {value.lat ? "📍 Exact location set for delivery times" : "Use my current location for delivery times"}
      </button>
      <fieldset>
        <legend>Allergies (Genie will never add these)</legend>
        <div className="checks">
          {ALLERGENS.map((a) => (
            <label key={a} className={value.allergens.includes(a) ? "on" : ""}>
              <input type="checkbox" checked={value.allergens.includes(a)}
                onChange={(e) => set({ ...value, allergens: e.target.checked ? [...value.allergens, a] : value.allergens.filter((x) => x !== a) })} />
              {label(a)}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

export function AuthScreen({ onDone }: { onDone: (p: Profile) => void }) {
  const [mode, setMode] = useState<"login" | "register">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [food, setFood] = useState<Food>({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500, address: "" });
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      onDone(await api<Profile>(`/auth/${mode}`, "POST", mode === "login" ? { email, password } : { email, password, name: name || undefined, ...food }));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="auth">
      <div className="hero">
        <h1>🧞 Twiggy Genie</h1>
        <p>“Something spicy under ₹300, here in 30 minutes, no peanuts.” Say it, check it, eat it.</p>
      </div>
      <form className="card" onSubmit={submit}>
        <div className="tabs">
          <button type="button" className={mode === "register" ? "on" : ""} onClick={() => setMode("register")}>Sign up</button>
          <button type="button" className={mode === "login" ? "on" : ""} onClick={() => setMode("login")}>Log in</button>
        </div>
        {mode === "register" && <label>Name<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>}
        <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
        <label>Password<input type="password" required minLength={mode === "register" ? 8 : 1} value={password}
          onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
        {mode === "register" && <FoodFields value={food} set={setFood} />}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">{mode === "login" ? "Log in" : "Create account"}</button>
      </form>
    </div>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="dialog-head"><h2>{title}</h2><button className="ghost" onClick={onClose} aria-label="Close">✕</button></div>
        {children}
      </div>
    </div>
  );
}

export function ProfileDialog({ me, onClose, onSaved }: { me: Profile; onClose: () => void; onSaved: (p: Profile) => void }) {
  const [food, setFood] = useState<Food>({ diet: me.diet, allergens: me.allergens, city: me.city, budget: me.default_budget, address: me.address });
  const [error, setError] = useState("");
  return (
    <Dialog title="Your food profile" onClose={onClose}>
      <FoodFields value={food} set={setFood} />
      {error && <p className="error">{error}</p>}
      <button className="primary" onClick={() => api<Profile>("/me", "PUT", food).then(onSaved, (e) => setError(e.message))}>Save</button>
    </Dialog>
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState("");
  const url = `${location.origin}/mcp`;
  const t = token || "<your-token>";
  const snippets: [string, string][] = [
    ["Claude Code", `claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${t}"`],
    ["Cursor (~/.cursor/mcp.json)", JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)],
    ["Claude Desktop (claude_desktop_config.json)", JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${t}` } } } }, null, 2)],
    ["MCP Inspector", `npx @modelcontextprotocol/inspector  # Streamable HTTP → ${url}, Bearer ${t}`],
  ];
  return (
    <Dialog title="Order from your own AI assistant" onClose={onClose}>
      <p>Your assistant gets your cart and orders, under the same allergy, diet and confirmation rules. It can't change your profile or address.</p>
      <div className="row">
        <button className="primary" onClick={() => api("/tokens", "POST").then((r) => setToken(r.token))}>Create access token</button>
        <button className="ghost" onClick={() => api("/tokens", "DELETE").then(() => setToken(""))}>Revoke all</button>
      </div>
      {token && <p className="hint">Copy it now; it is shown only once.</p>}
      {snippets.map(([name, code]) => (
        <div key={name} className="snippet">
          <div><b>{name}</b><button className="link" onClick={() => navigator.clipboard.writeText(code)}>Copy</button></div>
          <pre>{code}</pre>
        </div>
      ))}
    </Dialog>
  );
}
