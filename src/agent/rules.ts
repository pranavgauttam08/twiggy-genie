/**
 * Deterministic planner that speaks the same interface as an LLM: it emits tool calls and reads
 * tool results. It runs when no API key is configured and takes over if the LLM fails.
 */
import { violations } from "../domain/safety.ts";
import type { LlmProvider, LlmRequest, LlmResponse, ToolCall, ToolResult } from "./llm.ts";

let seq = 0;
const call = (name: string, args: Record<string, unknown>): LlmResponse => ({
  text: "", toolCalls: [{ id: `rule_${++seq}`, name, args } satisfies ToolCall], usage: { input: 0, output: 0 },
});
const say = (text: string): LlmResponse => ({ text, toolCalls: [], usage: { input: 0, output: 0 } });

export const rulesPlanner: LlmProvider = {
  name: "rules",
  model: "deterministic-planner",
  price: { input: 0, output: 0 },
  async complete(req) {
    const res = plan(req);
    if (res.text) req.onText(res.text);
    return res;
  },
};

function turnResults(req: LlmRequest): ToolResult[] {
  const out: ToolResult[] = [];
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i]!;
    if (m.role === "user") break;
    if (m.role === "tool") out.unshift(...m.results);
  }
  return out;
}

const errorOf = (r: ToolResult) => r.data?.error?.message ?? "that did not work";

function plan(req: LlmRequest): LlmResponse {
  const { intent: i, budget, maxTotal } = req.context;
  const results = turnResults(req);
  const last = (name: string) => [...results].reverse().find((r) => r.name === name);
  const hi = i.hinglish;
  if (results.length > 12) return say("I couldn't complete that. Could you say it another way?");

  if (i.cancelOrder || i.track) {
    const t = last("track_order");
    if (!t) return call("track_order", {});
    if (t.isError) return say("You don't have any orders yet.");
    if (i.track) return say(`Order from ${t.data.restaurant_name} is ${t.data.status.replace(/_/g, " ").toLowerCase()}, about ${t.data.minutes_remaining} min to go.`);
    const c = last("cancel_order");
    if (!c) return call("cancel_order", { order_id: t.data.order_id });
    return say(c.isError ? errorOf(c) : `Cancelled your order from ${c.data.restaurant_name}.`);
  }

  if (i.usual) {
    const u = last("get_usual");
    if (!u) return call("get_usual", i.restaurant ? { restaurant_name: i.restaurant } : {});
    const first = u.data?.usuals?.[0];
    if (!first) return say(`I don't have a usual${i.restaurant ? ` from ${i.restaurant}` : ""} for you yet. What would you like?`);
    const a = last("add_to_cart");
    if (!a) return call("add_to_cart", { dish_id: first.dish_id, quantity: i.quantity ?? first.typical_quantity, replace_cart: true });
    return say(a.isError ? errorOf(a) : `Added your usual from ${first.restaurant_name}: ${first.name}.`);
  }

  const cartView = last("view_cart");
  if (!cartView) return call("view_cart", {});
  const cart = cartView.data;
  const hasCart = cart && !cart.empty;

  if (hasCart && (i.remove || i.swap)) return edit(req, results, cart);

  if (hasCart && (i.reference || i.oneMore || (i.quantity && !i.dishQuery && !i.category && !i.restaurant))) {
    const item = pickItem(cart.items, i.dishQuery);
    const u = last("update_cart_item");
    if (!u) {
      const quantity = i.oneMore ? item.quantity + 1 : (i.quantity ?? item.quantity + 1);
      return call("update_cart_item", { dish_id: item.dish_id, quantity });
    }
    return say(u.isError ? errorOf(u) : `Updated ${item.name}.`);
  }
  if (!hasCart && (i.reference || i.oneMore))
    return say(`Your cart is empty. Which dish would you like${i.quantity ? ` ${i.quantity} of` : ""}?`);

  if (i.checkout && hasCart && !i.dishQuery) return say("Here is your order.");

  if (hasCart && i.add && (i.dishQuery || i.category || i.spice)) {
    const menu = last("get_menu");
    if (!menu) return call("get_menu", { restaurant_id: cart.restaurant_id });
    const added = last("add_to_cart");
    if (added) return say(added.isError ? errorOf(added) : `Added from ${cart.restaurant_name}.`);
    const dish = bestMatch(menu.data.dishes, i, maxTotal ? maxTotal - cart.total : undefined);
    if (!dish) return say(`${cart.restaurant_name} has nothing matching that which is safe for you.`);
    return call("add_to_cart", { dish_id: dish.dish_id, quantity: i.quantity ?? 1 });
  }

  return order(req, results, i.quantity ?? 1, maxTotal, budget, hi);
}

function pickItem(items: any[], query?: string) {
  const words = (query ?? "").split(" ").filter(Boolean);
  return items.find((it) => words.length && words.some((w) => it.name.toLowerCase().includes(w))) ?? items[items.length - 1];
}

function bestMatch(dishes: any[], i: LlmRequest["context"]["intent"], maxPrice?: number) {
  const words = (i.dishQuery ?? "").split(" ").filter(Boolean);
  return dishes
    .filter((d) => !words.length || words.every((w) => d.name.toLowerCase().includes(w)))
    .filter((d) => i.category !== "dessert" || /gulab|rasmalai|brownie|custard|chikki/i.test(d.name))
    .filter((d) => maxPrice == null || d.price <= maxPrice)
    .filter((d) => (i.spice === "mild" ? d.spice_level <= 2 : i.spice === "spicy" ? d.spice_level >= 4 : true))
    .sort((a, b) => b.rating - a.rating)[0];
}

/** "Swap the paneer for something less spicy", "remove the dosa". */
function edit(req: LlmRequest, results: ToolResult[], cart: any): LlmResponse {
  const i = req.context.intent;
  const lower = i.text.toLowerCase();
  const [before, after = ""] = lower.split(/\b(?:for|with|to)\b/, 2);
  const target = cart.items.find((it: any) => before!.split(/\W+/).some((w: string) => w.length > 3 && it.name.toLowerCase().includes(w)))
    ?? cart.items[cart.items.length - 1];
  const last = (name: string) => [...results].reverse().find((r) => r.name === name);

  if (i.remove && !i.swap) {
    const u = last("update_cart_item");
    if (!u) return call("update_cart_item", { dish_id: target.dish_id, quantity: 0 });
    return say(u.isError ? errorOf(u) : `Removed ${target.name}.`);
  }

  const menu = last("get_menu");
  if (!menu) return call("get_menu", { restaurant_id: cart.restaurant_id });
  const removed = last("update_cart_item");
  const added = results.filter((r) => r.name === "add_to_cart");
  if (removed) {
    // Old item is out; the replacement is in, or the old one is restored.
    const plan = removedPlan.get(req.messages)!;
    if (!added.length) return call("add_to_cart", { dish_id: plan.next, quantity: plan.quantity });
    if (!added[0]!.isError) return say(`Swapped ${plan.oldName} for ${plan.newName}.`);
    if (added.length === 1) return call("add_to_cart", { dish_id: plan.old, quantity: plan.quantity });
    return say(`${errorOf(added[0]!)} I kept ${plan.oldName}.`);
  }
  const wanted = after.split(/\W+/).filter((w) => menu.data.dishes.some((d: any) => w.length > 2 && d.name.toLowerCase().includes(w)));
  const base = (n: string) => n.replace(/ \(.*\)$/, "");
  const room = req.context.maxTotal == null ? Infinity : (req.context.maxTotal - cart.total + target.line_total) / target.quantity;
  const dessert = /gulab|rasmalai|brownie|custard|chikki/i;
  const candidates = menu.data.dishes
    .filter((d: any) => base(d.name) !== base(target.name) && d.price <= room)
    .filter((d: any) => !wanted.length || wanted.every((w) => d.name.toLowerCase().includes(w)))
    .filter((d: any) => (i.spice === "mild" ? d.spice_level < target.spice_level : i.spice === "spicy" ? d.spice_level > target.spice_level : true))
    // Desserts are not a like-for-like swap for a main course.
    .filter((d: any) => dessert.test(d.name) === dessert.test(target.name))
    .sort((a: any, b: any) => Math.abs(a.price - target.price) - Math.abs(b.price - target.price) || b.rating - a.rating);
  if (!candidates.length) return say(`I couldn't find a safe replacement for ${target.name} at ${cart.restaurant_name}. It's still in your cart.`);
  removedPlan.set(req.messages, { old: target.dish_id, oldName: target.name, next: candidates[0].dish_id, newName: candidates[0].name, quantity: target.quantity });
  return call("update_cart_item", { dish_id: target.dish_id, quantity: 0 });
}

/** The swap decided earlier in this turn, keyed by the turn's message list. */
const removedPlan = new WeakMap<object, { old: string; oldName: string; next: string; newName: string; quantity: number }>();

function order(req: LlmRequest, results: ToolResult[], quantity: number, maxTotal: number | undefined, budget: number, hi: boolean): LlmResponse {
  const i = req.context.intent;
  const searches = results.filter((r) => r.name === "search_restaurants");
  const adds = results.filter((r) => r.name === "add_to_cart");
  const ok = adds.find((r) => !r.isError);
  if (ok) {
    const c = ok.data;
    const item = c.items[c.items.length - 1];
    const note = i.restaurant && !c.restaurant_name.toLowerCase().includes(i.restaurant.toLowerCase())
      ? `I couldn't find "${i.restaurant}" near you, so this is from ${c.restaurant_name}. ` : "";
    return say(note + (hi ? `${c.restaurant_name} se ${item.name} cart mein daal diya.` : `I picked ${item.name} from ${c.restaurant_name}.`));
  }

  const signal = i.dishQuery || i.category || i.cuisine || i.restaurant || i.spice || i.maxTotal || i.maxEta || i.diet || i.allergens.length || /\b(?:lunch|dinner|meal)\b/i.test(i.text);
  if (!signal && !results.some((r) => r.name === "search_restaurants"))
    return say(hi ? "Kya khana chahenge? Dish ya cuisine bataiye." : "What would you like to eat? A dish, a cuisine or a budget is enough to start.");

  // Search plan from strictest to most relaxed. A limit the user stated is never relaxed.
  const perDish = maxTotal ? Math.floor(maxTotal / quantity) : undefined;
  const base: Record<string, unknown> = {
    query: i.restaurant ?? i.dishQuery,
    category: i.category,
    cuisine: i.cuisine,
    min_spice: i.spice === "spicy" ? 4 : undefined,
    max_spice: i.spice === "mild" ? 2 : undefined,
    max_eta_minutes: i.maxEta,
    max_price: perDish ?? (quantity === 1 ? budget : undefined),
    limit: 10,
  };
  const attempts: Record<string, unknown>[] = [base];
  if (i.spice) attempts.push({ ...base, min_spice: i.spice === "spicy" ? 3 : undefined, max_spice: i.spice === "mild" ? 3 : undefined });
  if (!maxTotal && base.max_price) attempts.push({ ...base, max_price: undefined });
  if (i.restaurant) attempts.push({ ...base, query: i.dishQuery });

  if (!searches.length) return call("search_restaurants", base);
  // Extra searches after every attempt failed only find something to offer; they never add.
  const words = (i.dishQuery ?? "").split(" ").filter(Boolean);
  const fallbacks: Record<string, unknown>[] = maxTotal
    ? [{ query: i.dishQuery, category: i.category, sort: "price", limit: 3 }]
    : words.length > 1
      ? [{ query: words[words.length - 1], category: i.category, limit: 3 }, { query: words[0], category: i.category, limit: 3 }]
      : i.category || i.cuisine ? [{ limit: 3 }] : [];
  if (searches.length > attempts.length) {
    const found = searches[searches.length - 1]!.data;
    const next = fallbacks[searches.length - attempts.length];
    return !found.results?.length && next ? call("search_restaurants", next) : offer(i, found, maxTotal);
  }
  const current = searches[searches.length - 1]!;
  const data = current.data;
  if (current.isError) return say(errorOf(current));

  // The requested dish itself can be off limits ("crab masala" with a shellfish allergy): say why.
  const applied = searches[0]!.data.applied;
  const reasons = i.dishQuery
    ? violations({ name: i.dishQuery, veg_type: "veg", jain_friendly: true, allergens: [] }, { diet: applied.diet, allergens: applied.exclude_allergens })
    : [];
  if (reasons.length) {
    const tail = i.dishQuery!.split(" ").pop()!;
    const alternative = /rice|biryani|dosa|roll/.test(tail) ? { query: tail } : applied.diet === "nonveg" ? { query: "chicken" } : {};
    if (searches.length === 1) return call("search_restaurants", { ...alternative, max_price: perDish, limit: 5 });
    return refusal({ ...searches[0]!.data, excluded_examples: [i.dishQuery] }, searches[searches.length - 1]!.data.results ?? []);
  }

  let found: any[] = data.results ?? [];
  if (i.restaurant && found.length) {
    const exact = found.filter((r) => r.name.toLowerCase() === i.restaurant!.toLowerCase());
    const sameNumber = found.filter((r) => r.name.match(/\d+$/)?.[0]?.replace(/^0+/, "") === i.restaurant!.match(/\d+$/)?.[0]);
    found = exact.length ? exact : sameNumber.length ? sameNumber : found;
  }
  // A named restaurant that does not exist is a question for the user, not a silent substitution.
  const unknownPlace = i.restaurant && found.length && !found.some((r) => r.name.toLowerCase().includes(i.restaurant!.toLowerCase()) || r.name.match(/\d+$/)?.[0] === i.restaurant!.match(/\d+$/)?.[0]);
  if (unknownPlace) {
    const list = found.slice(0, 3).map((r, n) => `${n + 1}. ${r.dishes[0].name} (₹${r.dishes[0].price}) from ${r.name}`).join("\n");
    return say(`I couldn't find "${i.restaurant}" near you. Here are some good options instead:\n${list}\nSay "add the first one" if you'd like it.`);
  }
  // A safety exclusion of what was asked for is final: offer alternatives, never substitute silently.
  const blocked = searches[0]!.data.excluded_unsafe > 0 && !searches[0]!.data.results.length && (i.dishQuery || i.category);

  if (!found.length) {
    if (blocked) {
      const words = (i.dishQuery ?? "").split(" ").filter(Boolean);
      const tail = words[words.length - 1];
      const alternativeQuery = i.category ? {} : { query: tail === "curry" ? "chicken" : tail };
      if (searches.length === 1) return call("search_restaurants", { ...alternativeQuery, max_price: perDish, limit: 5 });
      return refusal(searches[0]!.data, []);
    }
    const next = attempts[searches.length];
    if (next) return call("search_restaurants", next);
    return fallbacks[0] ? call("search_restaurants", fallbacks[0]) : offer(i, { results: [] }, maxTotal);
  }
  if (blocked) return refusal(searches[0]!.data, found);

  const tried = new Set(adds.map((_, n) => n));
  const options = found
    .flatMap((r) => r.dishes.map((d: any) => ({ ...d, restaurant_rating: r.rating, restaurant: r.name })))
    .filter((d) => maxTotal == null || d.price * quantity <= maxTotal)
    .sort((a, b) =>
      (i.spice === "spicy" ? b.spice_level - a.spice_level : 0) ||
      b.rating + b.restaurant_rating - (a.rating + a.restaurant_rating) || a.price - b.price);
  if (!options.length || adds.length >= 3)
    return say(adds.length ? errorOf(adds[adds.length - 1]!) : `Nothing fits ₹${maxTotal} for ${quantity}. Want to raise the budget or order fewer?`);
  return call("add_to_cart", { dish_id: options[tried.size]?.dish_id ?? options[0].dish_id, quantity, replace_cart: true });
}

function offer(i: LlmRequest["context"]["intent"], data: any, maxTotal?: number): LlmResponse {
  const wanted = i.dishQuery ?? i.category ?? "anything matching that";
  const limits = `${maxTotal ? ` under ₹${maxTotal}` : ""}${i.maxEta ? ` within ${i.maxEta} minutes` : ""}`;
  const list = (data.results ?? []).slice(0, 3)
    .map((r: any, n: number) => `${n + 1}. ${r.dishes[0].name} (₹${r.dishes[0].price}) from ${r.name}`).join("\n");
  if (!list) return say(`I couldn't find a safe option for ${wanted}${limits} near you. Would you like to change something?`);
  return say(`I couldn't find ${wanted}${limits} that is safe for you near you. The closest options are:\n${list}\nSay "add the first one" if you'd like it.`);
}

function refusal(first: any, alternatives: any[]): LlmResponse {
  const why = [
    first.applied.exclude_allergens.length ? `your ${first.applied.exclude_allergens.join(", ").replace(/_/g, " ")} allergy` : "",
    first.applied.diet !== "nonveg" ? `your ${first.applied.diet} diet` : "",
  ].filter(Boolean).join(" and ");
  const list = alternatives.slice(0, 3).map((r, n) => `${n + 1}. ${r.dishes[0].name} (₹${r.dishes[0].price}) from ${r.name}`).join("\n");
  return say(`I can't order ${first.excluded_examples.join(", ") || "that"} because of ${why}.` +
    (list ? `\nSafe alternatives:\n${list}\nShould I add one of these?` : " Would you like something else?"));
}
