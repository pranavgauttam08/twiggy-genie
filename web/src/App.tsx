import { useCallback, useEffect, useState } from "react";
import { api, label, type Profile } from "./api.ts";
import { AuthScreen, ConnectDialog, ProfileDialog } from "./components/Account.tsx";
import { Chat } from "./components/Chat.tsx";
import { GuestPage } from "./components/Guest.tsx";
import { Sidebar } from "./components/Sidebar.tsx";

export function App() {
  const code = /^\/group\/([\w-]+)/.exec(location.pathname)?.[1];
  return code ? <GuestPage code={code} /> : <Home />;
}

function Home() {
  const [me, setMe] = useState<Profile | null | undefined>(undefined);
  const [dialog, setDialog] = useState<"profile" | "connect" | null>(null);
  const [cartVersion, setCartVersion] = useState(0);
  const [orderVersion, setOrderVersion] = useState(0);
  const [outbox, setOutbox] = useState<{ text: string; n: number } | null>(null);
  const [liveNote, setLiveNote] = useState<{ text: string; n: number } | null>(null);
  const [showCart, setShowCart] = useState(false);

  useEffect(() => {
    api<Profile>("/me").then(setMe, () => setMe(null));
  }, []);

  const refresh = useCallback(() => {
    setCartVersion((v) => v + 1);
    setOrderVersion((v) => v + 1);
  }, []);

  // Live cart and order tracking
  useEffect(() => {
    if (!me) return;
    const source = new EventSource("/api/events");
    source.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === "cart") setCartVersion((v) => v + 1);
      if (e.type === "order") {
        setOrderVersion((v) => v + 1);
        const text: Record<string, string> = {
          ACCEPTED: "👍 accepted your order", PREPARING: "👨‍🍳 is preparing your food", OUT_FOR_DELIVERY: "🛵 sent it out for delivery",
          DELIVERED: "✅ delivered. Enjoy!", CANCELLED: "✖️ order cancelled",
        };
        if (text[e.status]) setLiveNote({ text: `${e.restaurant} ${text[e.status]}`, n: Date.now() });
      }
    };
    return () => source.close();
  }, [me?.email]);

  const send = useCallback((text: string) => {
    setShowCart(false);
    setOutbox({ text, n: Date.now() });
  }, []);

  if (me === undefined) return <div className="boot">Loading…</div>;
  if (me === null) return <AuthScreen onDone={setMe} />;

  return (
    <div className="shell">
      <header>
        <div className="brand"><span aria-hidden>🧞</span> <span className="wide-only">Twiggy</span> <b>Genie</b></div>
        <button className="chips" onClick={() => setDialog("profile")} title="Edit your food profile">
          <span>📍 {me.city}</span>
          <span>{me.diet === "nonveg" ? "Non-veg" : me.diet[0]!.toUpperCase() + me.diet.slice(1)}</span>
          {me.allergens.length > 0 && <span className="warn">No {me.allergens.map(label).join(", ")}</span>}
          <span>₹{me.default_budget}</span>
        </button>
        <nav>
          <button className="ghost cart-toggle" onClick={() => setShowCart((s) => !s)}>{showCart ? "Chat" : "Cart"}</button>
          <button className="ghost" onClick={() => setDialog("connect")}>Connect<span className="wide-only"> assistant</span></button>
          <button className="ghost" onClick={() => api("/auth/logout", "POST").then(() => location.reload())}>Log out</button>
        </nav>
      </header>
      <main className={showCart ? "show-cart" : ""}>
        <Chat outbox={outbox} liveNote={liveNote} onTurnDone={refresh} city={me.city} />
        <Sidebar cartVersion={cartVersion} orderVersion={orderVersion} send={send} />
      </main>
      {dialog === "profile" && <ProfileDialog me={me} onClose={() => setDialog(null)} onSaved={(p) => { setMe(p); setDialog(null); refresh(); }} />}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
