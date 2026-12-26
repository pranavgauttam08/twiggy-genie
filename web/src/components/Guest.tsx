import { useEffect, useState } from "react";
import { ALLERGENS, DIETS, api, label, rupees } from "../api.ts";

/** A friend opens the share link, states their own restrictions, and adds dishes to the host's cart. */
export function GuestPage({ code }: { code: string }) {
  const [name, setName] = useState("");
  const [diet, setDiet] = useState("nonveg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [menu, setMenu] = useState<any>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api(`/groups/${code}?diet=${diet}&allergens=${allergens.join(",")}`).then(setMenu, (e) => setMessage(e.message));
  }, [code, diet, allergens]);

  const add = (d: any) => {
    if (!name.trim()) return setMessage("Enter your name first.");
    api(`/groups/${code}/items`, "POST", { guest_name: name, diet, allergens, dish_id: d.dish_id, quantity: 1 })
      .then(() => setMessage(`Added ${d.name} to ${menu.host_name}'s cart ✓`), (e) => setMessage(e.message));
  };

  return (
    <div className="guest">
      <h1>🧞 {menu ? `${menu.host_name}'s group order` : "Group order"}</h1>
      {menu && <p>{menu.restaurant.name} · {menu.restaurant.cuisine} · ★ {menu.restaurant.rating}</p>}
      <div className="card">
        <label>Your name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} /></label>
        <label>Your diet
          <select value={diet} onChange={(e) => setDiet(e.target.value)}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </label>
        <div className="checks">
          {ALLERGENS.map((a) => (
            <label key={a} className={allergens.includes(a) ? "on" : ""}>
              <input type="checkbox" checked={allergens.includes(a)} onChange={(e) => setAllergens(e.target.checked ? [...allergens, a] : allergens.filter((x) => x !== a))} />
              no {label(a)}
            </label>
          ))}
        </div>
      </div>
      {message && <p className="toast" role="status">{message}</p>}
      {menu?.dishes.map((d: any) => (
        <div key={d.dish_id} className="item card">
          <div><span className={`dot ${d.veg_type}`} /> {d.name}<small>{rupees(d.price)} · ★ {d.rating}{d.spice_level >= 4 && " · 🌶️"}</small></div>
          <button className="primary" onClick={() => add(d)}>Add</button>
        </div>
      ))}
    </div>
  );
}
