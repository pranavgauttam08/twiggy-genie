import { useEffect, useState } from "react";
import { api, rupees } from "../api.ts";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const STEP_LABEL: Record<string, string> = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered" };

export function Sidebar({ cartVersion, orderVersion, send }: { cartVersion: number; orderVersion: number; send: (text: string) => void }) {
  const [cart, setCart] = useState<any>(null);
  const [orders, setOrders] = useState<any[]>([]);
  const [link, setLink] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { api("/cart").then(setCart, () => {}); }, [cartVersion]);
  useEffect(() => { api<any[]>("/orders").then(setOrders, () => {}); }, [orderVersion]);
  useEffect(() => setLink(""), [cart?.restaurant_id]);

  const run = (p: Promise<any>) => { setError(""); p.then((c) => c && setCart(c), (e) => setError(e.message)); };
  const qty = (i: any, quantity: number) => run(api(`/cart/items/${i.dish_id}`, "PATCH", { quantity, added_by: i.added_by }));

  return (
    <aside>
      <section className="panel" aria-label="Cart">
        <h3>Your cart {cart?.restaurant_name && <small>{cart.restaurant_name}</small>}</h3>
        {error && <p className="error">{error}</p>}
        {!cart || cart.empty ? (
          <p className="muted">Empty. Ask Genie for something tasty.</p>
        ) : (
          <>
            {cart.items.map((i: any) => (
              <div key={i.dish_id + i.added_by} className="item">
                <div>
                  <span className={`dot ${i.veg_type}`} title={i.veg_type} /> {i.name}
                  <small>{rupees(i.price)}{i.added_by && ` · added by ${i.added_by}`}{i.spice_level >= 4 && " · 🌶️"}</small>
                </div>
                <div className="stepper">
                  <button onClick={() => qty(i, i.quantity - 1)} aria-label={`One less ${i.name}`}>−</button>
                  <span>{i.quantity}</span>
                  <button onClick={() => qty(i, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button>
                </div>
              </div>
            ))}
            <div className="line total"><span>Total · ~{cart.eta_minutes} min</span><span>{rupees(cart.total)}</span></div>
            <button className="primary wide" onClick={() => send("checkout")}>Review order</button>
            <div className="row">
              <button className="link" onClick={() => run(api("/groups", "POST", { restaurant_id: cart.restaurant_id }).then((g) => { setLink(`${location.origin}/group/${g.code}`); }))}>Order with friends</button>
              <button className="link" onClick={() => run(api("/cart", "DELETE"))}>Clear</button>
            </div>
            {link && (
              <div className="share">
                <input readOnly value={link} aria-label="Group order link" onFocus={(e) => e.target.select()} />
                <button className="ghost" onClick={() => navigator.clipboard.writeText(link)}>Copy</button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="panel" aria-label="Orders">
        <h3>Orders</h3>
        {orders.length === 0 && <p className="muted">No orders yet.</p>}
        {orders.slice(0, 3).map((o, n) => (
          <div key={o.order_id} className="order">
            <div className="line"><b>{o.restaurant_name}</b><span>{rupees(o.total)}</span></div>
            <small>{o.items.map((i: any) => `${i.quantity}× ${i.name}`).join(", ")}</small>
            {o.status === "CANCELLED" ? <p className="warn">Cancelled</p> : n === 0 || o.status !== "DELIVERED" ? (
              <>
                <ol className="track">
                  {STEPS.map((s, idx) => <li key={s} className={idx <= STEPS.indexOf(o.status) ? "done" : ""}>{STEP_LABEL[s]}</li>)}
                </ol>
                {o.status !== "DELIVERED" && <small>About {o.minutes_remaining} min to go</small>}
              </>
            ) : <p className="muted">Delivered</p>}
            {o.can_cancel && <button className="link" onClick={() => run(api(`/orders/${o.order_id}/cancel`, "POST").then(() => api<any[]>("/orders").then(setOrders)).then(() => null))}>Cancel order</button>}
          </div>
        ))}
      </section>
    </aside>
  );
}
