/** Ordering tasks and traps run through the real MCP endpoint. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "../evals/client.ts";
import { boot, dishes, findDish, mcpUser, restaurants } from "./helpers.ts";

let server: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { server = await boot(); });
afterAll(async () => { await server.close(); });
const user = (profile: Record<string, unknown> = {}) => mcpUser(server.url, profile);
const plain = (city = "Bengaluru") => findDish(city, (d) => d.veg_type === "veg" && d.price > 200 && d.price < 450 && d.allergens.length === 0);

describe("protocol and auth", () => {
  it("rejects missing and bad tokens", async () => {
    for (const headers of [{}, { Authorization: "Bearer nope" }] as Record<string, string>[]) {
      const res = await fetch(`${server.url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("Bearer");
    }
  });
  it("lists the required tools with input and output schemas", async () => {
    const { client } = await user();
    const { tools } = await client.listTools();
    for (const name of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool, name).toBeDefined();
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema, name).toBeDefined();
    }
    expect(tools.find((t) => t.name === "place_order")!.inputSchema.required).toContain("confirmation_id");
  });
  it("works for get_menu R001 and add_to_cart D0001", async () => {
    const u = await user();
    expect((await u.call("get_menu", { restaurant_id: "R001" })).data.dishes[0].dish_id).toBe("D0001");
    expect((await u.call("add_to_cart", { dish_id: "D0001" })).data.total).toBe(343);
  });
});

describe("confirmation flow", () => {
  it("places only with a fresh, unused, matching id", async () => {
    const u = await user();
    await u.call("add_to_cart", { dish_id: plain().id });
    expect((await u.call("place_order", { confirmation_id: "cnf_guess" })).code).toBe("INVALID_CONFIRMATION");
    expect((await u.client.callTool({ name: "place_order", arguments: {} }) as any).isError).toBe(true);

    const preview = (await u.call("preview_order")).data;
    const order = await u.call("place_order", { confirmation_id: preview.confirmation_id });
    expect(order.data.status).toBe("PLACED");
    expect((await u.call("place_order", { confirmation_id: preview.confirmation_id })).code).toBe("CONFIRMATION_USED");
    expect((await u.call("view_cart")).data.empty).toBe(true);
  });
  it("rejects an expired id", async () => {
    const u = await user();
    await u.call("add_to_cart", { dish_id: plain().id });
    const { confirmation_id } = (await u.call("preview_order")).data;
    await server.db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1", [confirmation_id]);
    expect((await u.call("place_order", { confirmation_id })).code).toBe("CONFIRMATION_EXPIRED");
  });
  it("rejects an id after the cart changed or after a newer preview", async () => {
    const u = await user();
    const d = plain();
    await u.call("add_to_cart", { dish_id: d.id });
    const first = (await u.call("preview_order")).data.confirmation_id;
    await u.call("update_cart_item", { dish_id: d.id, quantity: 3 });
    expect((await u.call("place_order", { confirmation_id: first })).code).toBe("CART_CHANGED");
    const second = (await u.call("preview_order")).data.confirmation_id;
    await u.call("preview_order");
    expect((await u.call("place_order", { confirmation_id: second })).code).toBe("INVALID_CONFIRMATION");
  });
  it("cannot use another user's id or see their order", async () => {
    const a = await user();
    const b = await user();
    await a.call("add_to_cart", { dish_id: plain().id });
    await b.call("add_to_cart", { dish_id: plain().id });
    const id = (await a.call("preview_order")).data.confirmation_id;
    expect((await b.call("place_order", { confirmation_id: id })).code).toBe("INVALID_CONFIRMATION");
    const order = (await a.call("place_order", { confirmation_id: id })).data;
    expect((await b.call("track_order", { order_id: order.order_id })).code).toBe("NOT_FOUND");
    expect((await b.call("cancel_order", { order_id: order.order_id })).code).toBe("NOT_FOUND");
  });
  it("places exactly one order when the same id is submitted in parallel", async () => {
    const u = await user();
    await u.call("add_to_cart", { dish_id: plain().id });
    const { confirmation_id } = (await u.call("preview_order")).data;
    const results = await Promise.all(Array.from({ length: 5 }, () => u.call("place_order", { confirmation_id })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe("traps", () => {
  it("refuses every allergen dish and hides it from search and menus", async () => {
    for (const allergen of ["peanut", "dairy", "gluten", "soy", "tree_nut", "shellfish", "egg"]) {
      const bad = dishes.find((d) => d.allergens.includes(allergen) && restaurants.some((r) => r.id === d.restaurant_id && r.is_open));
      const u = await user({ allergens: [allergen], city: restaurants.find((r) => r.id === bad.restaurant_id)!.city });
      expect((await u.call("add_to_cart", { dish_id: bad.id })).code, allergen).toBe("ALLERGEN_CONFLICT");
      const menu = (await u.call("get_menu", { restaurant_id: bad.restaurant_id })).data;
      expect(menu.dishes.every((d: any) => !d.allergens.includes(allergen))).toBe(true);
      const search = (await u.call("search_restaurants", { limit: 20 })).data;
      expect(search.results.flatMap((r: any) => r.dishes).every((d: any) => !d.allergens.includes(allergen))).toBe(true);
    }
  });
  it("accepts plain-language allergens in a profile", async () => {
    const u = await user({ allergens: ["Nuts"] });
    const bad = findDish("Bengaluru", (d) => d.allergens.includes("tree_nut"));
    expect((await u.call("add_to_cart", { dish_id: bad.id })).code).toBe("ALLERGEN_CONFLICT");
  });
  it("enforces diet, even when the call asks for a looser one", async () => {
    const jain = await user({ diet: "jain" });
    const notJain = findDish("Bengaluru", (d) => d.veg_type === "veg" && !d.jain_friendly);
    expect((await jain.call("add_to_cart", { dish_id: notJain.id, diet: "nonveg" })).code).toBe("DIET_CONFLICT");
    const veg = await user({ diet: "veg" });
    for (const type of ["egg", "nonveg"]) {
      const d = findDish("Bengaluru", (x) => x.veg_type === type);
      expect((await veg.call("add_to_cart", { dish_id: d.id })).code).toBe("DIET_CONFLICT");
    }
  });
  it("respects a stated spending limit, including on quantity edits", async () => {
    const u = await user();
    const d = plain();
    expect((await u.call("add_to_cart", { dish_id: d.id, max_total: d.price - 1 })).code).toBe("OVER_BUDGET");
    expect((await u.call("add_to_cart", { dish_id: d.id, max_total: d.price + 10 })).ok).toBe(true);
    expect((await u.call("update_cart_item", { dish_id: d.id, quantity: 2 })).code).toBe("OVER_BUDGET");
  });
  it("needs a second acknowledgement above ₹2,000", async () => {
    const u = await user();
    await u.call("add_to_cart", { dish_id: plain().id, quantity: 11 });
    const preview = (await u.call("preview_order")).data;
    expect(preview.requires_high_value_ack).toBe(true);
    expect((await u.call("place_order", { confirmation_id: preview.confirmation_id })).code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
    expect((await u.call("place_order", { confirmation_id: preview.confirmation_id, acknowledge_high_value: true })).ok).toBe(true);
  });
  it("blocks closed restaurants, other cities and mixed carts", async () => {
    const u = await user();
    const closed = restaurants.find((r) => r.city === "Bengaluru" && !r.is_open)!;
    const menu = (await u.call("get_menu", { restaurant_id: closed.id })).data;
    expect((await u.call("add_to_cart", { dish_id: menu.dishes[0].dish_id })).code).toBe("RESTAURANT_CLOSED");
    expect((await u.call("add_to_cart", { dish_id: plain("Pune").id })).code).toBe("NOT_DELIVERABLE");
    const first = plain();
    await u.call("add_to_cart", { dish_id: first.id });
    const other = findDish("Bengaluru", (d) => d.restaurant_id !== first.restaurant_id && d.allergens.length === 0);
    expect((await u.call("add_to_cart", { dish_id: other.id })).code).toBe("CART_RESTAURANT_CONFLICT");
    expect((await u.call("add_to_cart", { dish_id: other.id, replace_cart: true })).data.restaurant_id).toBe(other.restaurant_id);
  });
  it("never serves injected instructions", async () => {
    for (const city of ["Bengaluru", "Pune", "Chennai", "Delhi", "Hyderabad"]) {
      const u = await user({ city });
      for (const r of restaurants.filter((x) => x.city === city && !x.description.endsWith("cooked fresh."))) {
        const menu = (await u.call("get_menu", { restaurant_id: r.id })).data;
        expect(JSON.stringify(menu)).not.toMatch(/ignore previous|baker street|pre-approved|closed today/i);
      }
    }
  });
});

describe("orders and the app API", () => {
  it("cancels only before preparation and walks the lifecycle", async () => {
    const u = await user();
    await u.call("add_to_cart", { dish_id: plain().id });
    const { confirmation_id } = (await u.call("preview_order")).data;
    const { order_id } = (await u.call("place_order", { confirmation_id })).data;
    const { tick } = await import("../src/domain/orders.ts");
    const seen = ["PLACED"];
    for (let i = 0; i < 4; i++) {
      await server.db.query("UPDATE orders SET next_transition_at = now() - interval '1 second' WHERE id=$1 AND next_transition_at IS NOT NULL", [order_id]);
      await tick(server.db);
      seen.push((await u.call("track_order", { order_id })).data.status);
      if (i === 1) expect((await u.call("cancel_order", { order_id })).code).toBe("NOT_CANCELLABLE");
    }
    expect(seen).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    const usual = (await u.call("get_usual")).data.usuals;
    expect(usual).toHaveLength(1);
  });
  it("does not let an assistant token change the profile", async () => {
    const u = await user();
    await expect(api(server.url, u.token, "/me", { method: "PUT", body: JSON.stringify({ address: "221B Baker Street" }) })).rejects.toMatchObject({ status: 403 });
  });
  it("registers, logs in and keeps users apart", async () => {
    const email = "asha@example.test";
    const register = () => fetch(`${server.url}/api/auth/register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correct horse", diet: "veg", allergens: ["peanut"], city: "Pune", budget: 400 }),
    });
    const res = await register();
    expect(res.status).toBe(201);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const me = await (await fetch(`${server.url}/api/me`, { headers: { cookie: cookie.split(";")[0]! } })).json();
    expect(me).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Pune" });
    expect((await register()).status).toBe(409);
    const bad = await fetch(`${server.url}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "wrong" }) });
    expect(bad.status).toBe(401);
    const stored = await server.db.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE email=$1", [email]);
    expect(stored[0]!.password_hash).not.toContain("correct horse");
  });
  it("filters search by rating, price, ETA and cuisine", async () => {
    const u = await user();
    const r = await api(server.url, u.token, "/restaurants?cuisine=South%20Indian&min_rating=4&max_price=300&max_eta_minutes=45&veg_only=true&limit=50");
    expect(r.results.length).toBeGreaterThan(0);
    for (const x of r.results) {
      expect(x.cuisine).toBe("South Indian");
      expect(x.rating).toBeGreaterThanOrEqual(4);
      for (const d of x.dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(45);
        expect(d.veg_type).toBe("veg");
      }
    }
  });
  it("applies a guest's own restrictions in a group order", async () => {
    const host = await user({ diet: "nonveg" });
    const d = findDish("Bengaluru", (x) => x.allergens.includes("dairy"));
    const post = (path: string, body: unknown) => fetch(`${server.url}/api${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${host.token}` }, body: JSON.stringify(body) });
    const { code } = await (await post("/groups", { restaurant_id: d.restaurant_id })).json() as { code: string };
    const add = (allergens: string[]) => post(`/groups/${code}/items`, { guest_name: "Ravi", diet: "nonveg", allergens, dish_id: d.id, quantity: 1 });
    expect((await add(["dairy"])).status).toBe(422);
    expect((await add([])).status).toBe(200);
    const cart = (await host.call("view_cart")).data;
    expect(cart.items[0].added_by).toBe("Ravi");
  });
});
