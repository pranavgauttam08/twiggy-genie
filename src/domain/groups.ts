/** Group orders: a share link lets friends add dishes to the host's cart, under their own restrictions. */
import type { Db } from "../db/db.ts";
import { getProfile, newId } from "./auth.ts";
import { addToCart } from "./cart.ts";
import { getMenu, getRestaurant } from "./catalog.ts";
import { DomainError, notFound } from "./errors.ts";
import { acceptingOrders } from "./geo.ts";
import { DIETS, normalizeAllergens, type Diet } from "./safety.ts";

export async function createGroup(db: Db, hostId: string, restaurantId: string) {
  const profile = await getProfile(db, hostId);
  const r = await getRestaurant(db, restaurantId);
  if (!acceptingOrders(r) || r.city !== profile.city)
    throw new DomainError("RESTAURANT_CLOSED", `${r.name} can't take your order right now.`, 409);
  const code = newId("g", 12);
  await db.query("INSERT INTO group_sessions (code, host_user_id, restaurant_id, expires_at) VALUES ($1,$2,$3, now() + interval '2 hours')",
    [code, hostId, restaurantId]);
  return { code, restaurant_id: r.id, restaurant_name: r.name };
}

async function load(db: Db, code: string) {
  const [g] = await db.query<{ host_user_id: string; restaurant_id: string }>(
    "SELECT host_user_id, restaurant_id FROM group_sessions WHERE code=$1 AND expires_at > now()", [code]);
  if (!g) throw notFound("Group order");
  return g;
}

function guestConstraints(diet: string, allergens: string[]) {
  if (!DIETS.includes(diet as Diet)) throw new DomainError("BAD_PROFILE", "Unknown diet");
  return { diet: diet as Diet, allergens: normalizeAllergens(allergens) };
}

export async function groupMenu(db: Db, code: string, diet: string, allergens: string[]) {
  const g = await load(db, code);
  const host = await getProfile(db, g.host_user_id);
  // Only the city and location of the host are used; their diet and allergies are not applied or revealed.
  const neutral = { ...host, diet: "nonveg" as Diet, allergens: [] };
  const c = guestConstraints(diet, allergens);
  const menu = await getMenu(db, neutral, g.restaurant_id, { diet: c.diet, exclude_allergens: c.allergens });
  return { host_name: host.name.split(" ")[0]!, ...menu };
}

export async function groupAdd(db: Db, code: string, input: { guest_name: string; diet: string; allergens: string[]; dish_id: string; quantity: number }) {
  const g = await load(db, code);
  const name = input.guest_name.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 30);
  if (!name) throw new DomainError("BAD_REQUEST", "Please enter your name");
  const [dish] = await db.query<{ restaurant_id: string }>("SELECT restaurant_id FROM dishes WHERE id=$1", [input.dish_id]);
  if (dish?.restaurant_id !== g.restaurant_id) throw new DomainError("BAD_REQUEST", "That dish is not on this group's menu");
  if (input.quantity > 5) throw new DomainError("BAD_QUANTITY", "Friends can add at most 5 at a time");
  const cart = await addToCart(db, g.host_user_id, {
    dish_id: input.dish_id, quantity: input.quantity,
    guest: { name, constraints: guestConstraints(input.diet, input.allergens) },
  });
  return { added: true, items: cart.items.filter((i) => i.added_by === name) };
}
