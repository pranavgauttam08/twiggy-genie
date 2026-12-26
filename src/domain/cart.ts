import type { Db, Queryable } from "../db/db.ts";
import { getProfile, type Profile } from "./auth.ts";
import { getRestaurant, profileConstraints, type DishRow, type RestaurantRow } from "./catalog.ts";
import { DomainError, notFound } from "./errors.ts";
import { publish } from "./events.ts";
import { acceptingOrders, travelMinutes } from "./geo.ts";
import { tighten, violations, type Constraints, type Diet } from "./safety.ts";

export interface CartConstraints {
  diet?: Diet;
  allergens?: string[];
  max_total?: number;
}
export interface ItemRow extends DishRow {
  quantity: number;
  added_by: string;
  guest_constraints: Constraints | null;
}

export async function loadCart(q: Queryable, userId: string) {
  const [cart] = await q.query<{ restaurant_id: string; constraints: CartConstraints }>(
    "SELECT restaurant_id, constraints FROM carts WHERE user_id = $1",
    [userId],
  );
  if (!cart) return null;
  const items = await q.query<ItemRow>(
    `SELECT d.*, c.quantity, c.added_by, c.guest_constraints
       FROM cart_items c JOIN dishes d ON d.id = c.dish_id
      WHERE c.user_id = $1 ORDER BY c.added_at, d.id`,
    [userId],
  );
  const restaurant = await getRestaurant(q, cart.restaurant_id);
  return { restaurant, constraints: cart.constraints, items };
}

/** Serialises cart changes and ordering for one user inside a transaction. */
export const lockUser = (q: Queryable, userId: string) => q.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);

export const totalOf = (items: { price: number; quantity: number }[]) =>
  items.reduce((s, i) => s + i.price * i.quantity, 0);

export const etaOf = (items: ItemRow[], r: RestaurantRow, p: Profile) =>
  Math.max(0, ...items.map((i) => i.prep_minutes)) + travelMinutes(r, p);

export async function viewCart(q: Queryable, userId: string) {
  const profile = await getProfile(q, userId);
  const cart = await loadCart(q, userId);
  if (!cart) {
    return { empty: true, restaurant_id: null, restaurant_name: null, items: [], total: 0, eta_minutes: null, max_total: null };
  }
  return {
    empty: cart.items.length === 0,
    restaurant_id: cart.restaurant.id,
    restaurant_name: cart.restaurant.name,
    items: cart.items.map((i) => ({
      dish_id: i.id,
      name: i.name,
      price: i.price,
      quantity: i.quantity,
      line_total: i.price * i.quantity,
      spice_level: i.spice_level,
      veg_type: i.veg_type,
      allergens: i.allergens,
      added_by: i.added_by,
    })),
    total: totalOf(cart.items),
    eta_minutes: etaOf(cart.items, cart.restaurant, profile),
    max_total: cart.constraints.max_total ?? null,
  };
}

/** Throws unless every rule allows this dish for the person it is for. */
export function assertSafe(dish: DishRow, c: Constraints, who = "you") {
  const bad = violations(dish, c);
  if (!bad.length) return;
  const allergy = bad.some((b) => b.startsWith("contains") && b !== "contains meat");
  throw new DomainError(
    allergy ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT",
    `Blocked: ${dish.name} ${bad.join(" and ")}, which is not allowed for ${who}.`,
    422,
    { dish_id: dish.id, reasons: bad },
  );
}

export interface AddInput {
  dish_id: string;
  quantity?: number;
  replace_cart?: boolean;
  diet?: Diet;
  exclude_allergens?: string[];
  max_total?: number;
  guest?: { name: string; constraints: Constraints };
}

export async function addToCart(db: Db, userId: string, input: AddInput) {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50)
    throw new DomainError("BAD_QUANTITY", "Quantity must be between 1 and 50");

  await db.tx(async (q) => {
    await lockUser(q, userId);
    const profile = await getProfile(q, userId);
    const [dish] = await q.query<DishRow>("SELECT * FROM dishes WHERE id = $1", [input.dish_id]);
    if (!dish) throw notFound(`Dish ${input.dish_id}`);
    const restaurant = await getRestaurant(q, dish.restaurant_id);
    if (!acceptingOrders(restaurant))
      throw new DomainError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders.`, 409);
    if (restaurant.city !== profile.city)
      throw new DomainError("NOT_DELIVERABLE", `${restaurant.name} is in ${restaurant.city}; it does not deliver to ${profile.city}.`, 422);

    let cart = await loadCart(q, userId);
    if (cart && cart.restaurant.id !== restaurant.id) {
      if (cart.items.length && !input.replace_cart)
        throw new DomainError("CART_RESTAURANT_CONFLICT",
          `Your cart has items from ${cart.restaurant.name}. Pass replace_cart=true to start a new cart.`, 409);
      await q.query("DELETE FROM carts WHERE user_id = $1", [userId]);
      cart = null;
    }

    const stored: CartConstraints = cart?.constraints ?? {};
    const extra = tighten({ diet: "nonveg", allergens: [] }, stored, { diet: input.diet, allergens: input.exclude_allergens });
    const next: CartConstraints = {
      diet: input.guest ? stored.diet : extra.diet,
      allergens: input.guest ? stored.allergens : extra.allergens,
      max_total: input.max_total ?? stored.max_total,
    };
    const constraints = input.guest
      ? input.guest.constraints
      : tighten(profileConstraints(profile), next);
    assertSafe(dish, constraints, input.guest?.name ?? "you");

    const owner = input.guest?.name ?? "";
    const items = cart?.items ?? [];
    const newTotal = totalOf(items) + dish.price * quantity;
    if (next.max_total != null && newTotal > next.max_total)
      throw new DomainError("OVER_BUDGET",
        `Adding this would make the cart ₹${newTotal}, above the ₹${next.max_total} limit.`, 422,
        { total: newTotal, max_total: next.max_total });
    const existing = items.find((i) => i.id === dish.id && i.added_by === owner);
    if ((existing?.quantity ?? 0) + quantity > 50) throw new DomainError("BAD_QUANTITY", "At most 50 of one dish");

    await q.query(
      `INSERT INTO carts (user_id, restaurant_id, constraints) VALUES ($1,$2,$3)
       ON CONFLICT (user_id) DO UPDATE SET constraints = $3, updated_at = now()`,
      [userId, restaurant.id, JSON.stringify(next)],
    );
    await q.query(
      `INSERT INTO cart_items (user_id, dish_id, added_by, quantity, guest_constraints) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (user_id, dish_id, added_by) DO UPDATE SET quantity = cart_items.quantity + $4`,
      [userId, dish.id, owner, quantity, input.guest ? JSON.stringify(input.guest.constraints) : null],
    );
  });
  publish(userId, { type: "cart" });
  return viewCart(db, userId);
}

/** Set the quantity of an item already in the cart; 0 removes it. */
export async function updateItem(db: Db, userId: string, dishId: string, quantity: number, addedBy = "") {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50)
    throw new DomainError("BAD_QUANTITY", "Quantity must be between 0 and 50");
  await db.tx(async (q) => {
    await lockUser(q, userId);
    const cart = await loadCart(q, userId);
    const item = cart?.items.find((i) => i.id === dishId && i.added_by === addedBy);
    if (!cart || !item) throw notFound(`Cart item ${dishId}`);
    if (quantity > item.quantity && cart.constraints.max_total != null) {
      const total = totalOf(cart.items) + item.price * (quantity - item.quantity);
      if (total > cart.constraints.max_total)
        throw new DomainError("OVER_BUDGET",
          `${quantity} × ${item.name} would make the cart ₹${total}, above your ₹${cart.constraints.max_total} limit.`, 422,
          { total, max_total: cart.constraints.max_total });
    }
    if (quantity === 0) {
      await q.query("DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2 AND added_by=$3", [userId, dishId, addedBy]);
      if (cart.items.length === 1) await q.query("DELETE FROM carts WHERE user_id = $1", [userId]);
    } else {
      await q.query("UPDATE cart_items SET quantity=$4 WHERE user_id=$1 AND dish_id=$2 AND added_by=$3", [userId, dishId, addedBy, quantity]);
    }
  });
  publish(userId, { type: "cart" });
  return viewCart(db, userId);
}

/** Persist restrictions stated after items were added, so preview and place_order enforce them too. */
export async function setCartConstraints(db: Db, userId: string, extra: CartConstraints) {
  const cart = await loadCart(db, userId);
  if (!cart) return;
  const merged = tighten({ diet: "nonveg", allergens: [] }, cart.constraints, extra);
  const next: CartConstraints = { diet: merged.diet, allergens: merged.allergens, max_total: extra.max_total ?? cart.constraints.max_total };
  await db.query("UPDATE carts SET constraints=$2 WHERE user_id=$1", [userId, JSON.stringify(next)]);
}

export async function clearCart(db: Db, userId: string) {
  await db.query("DELETE FROM carts WHERE user_id = $1", [userId]);
  publish(userId, { type: "cart" });
}
