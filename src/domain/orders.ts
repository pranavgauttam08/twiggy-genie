import { createHash } from "node:crypto";
import type { Db, Queryable } from "../db/db.ts";
import { config } from "../config.ts";
import { getProfile, newId, type Profile } from "./auth.ts";
import { assertSafe, etaOf, loadCart, lockUser, totalOf } from "./cart.ts";
import { profileConstraints } from "./catalog.ts";
import { DomainError, notFound } from "./errors.ts";
import { publish } from "./events.ts";
import { acceptingOrders } from "./geo.ts";
import { tighten } from "./safety.ts";

export const FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const CANCELLABLE = ["PLACED", "ACCEPTED"];

/** Re-runs every rule against the live cart. Used by preview and again inside place_order. */
async function checkout(q: Queryable, userId: string) {
  const profile = await getProfile(q, userId);
  const cart = await loadCart(q, userId);
  if (!cart || !cart.items.length) throw new DomainError("CART_EMPTY", "Your cart is empty.", 409);
  if (!acceptingOrders(cart.restaurant))
    throw new DomainError("RESTAURANT_CLOSED", `${cart.restaurant.name} is closed and cannot take orders.`, 409);
  if (cart.restaurant.city !== profile.city)
    throw new DomainError("NOT_DELIVERABLE", `${cart.restaurant.name} does not deliver to ${profile.city}.`, 422);
  for (const item of cart.items) {
    const c = item.added_by && item.guest_constraints
      ? item.guest_constraints
      : tighten(profileConstraints(profile), cart.constraints);
    assertSafe(item, c, item.added_by || "you");
  }
  const total = totalOf(cart.items);
  if (cart.constraints.max_total != null && total > cart.constraints.max_total)
    throw new DomainError("OVER_BUDGET", `Cart is ₹${total}, above the ₹${cart.constraints.max_total} limit.`, 422);
  return { profile, cart, total, eta: etaOf(cart.items, cart.restaurant, profile) };
}

const addressLine = (p: Profile) => (p.address ? `${p.address}, ${p.city}` : `${p.city} (city centre)`);

function cartHash(restaurantId: string, items: { id: string; quantity: number; price: number; added_by: string }[], address: string) {
  const lines = items.map((i) => `${i.id}:${i.quantity}:${i.price}:${i.added_by}`).sort();
  return createHash("sha256").update(JSON.stringify([restaurantId, lines, address])).digest("hex");
}

export async function previewOrder(db: Db, userId: string) {
  return db.tx(async (q) => {
    await lockUser(q, userId);
    const { profile, cart, total, eta } = await checkout(q, userId);
    const id = newId("cnf", 18);
    const expires = new Date(Date.now() + config.confirmationTtlSeconds * 1000);
    // Only the newest preview can be used.
    await q.query("UPDATE confirmations SET revoked = true WHERE user_id = $1 AND used_at IS NULL", [userId]);
    await q.query("INSERT INTO confirmations (id, user_id, cart_hash, total, expires_at) VALUES ($1,$2,$3,$4,$5)", [
      id, userId, cartHash(cart.restaurant.id, cart.items, addressLine(profile)), total, expires.toISOString(),
    ]);
    const high = total > config.highValueThreshold;
    return {
      confirmation_id: id,
      expires_at: expires.toISOString(),
      restaurant_id: cart.restaurant.id,
      restaurant_name: cart.restaurant.name,
      items: cart.items.map((i) => ({
        dish_id: i.id, name: i.name, quantity: i.quantity, price: i.price,
        line_total: i.price * i.quantity, added_by: i.added_by,
      })),
      total,
      eta_minutes: eta,
      deliver_to: addressLine(profile),
      requires_high_value_ack: high,
      over_default_budget: total > profile.default_budget,
      next_step:
        "Show this summary to the user and wait for an explicit yes before calling place_order." +
        (high ? ` The total is above ₹${config.highValueThreshold}: ask the user to confirm the amount a second time, then pass acknowledge_high_value=true.` : ""),
    };
  });
}

export async function placeOrder(db: Db, userId: string, confirmationId: string, ackHighValue = false) {
  const orderId = await db.tx(async (q) => {
    await lockUser(q, userId);
    const [c] = await q.query<{ cart_hash: string; total: number; expired: boolean; used: boolean; revoked: boolean }>(
      `SELECT cart_hash, total, revoked, used_at IS NOT NULL AS used, expires_at <= now() AS expired
         FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [confirmationId ?? "", userId],
    );
    // Same answer for "does not exist" and "belongs to someone else".
    if (!c) throw new DomainError("INVALID_CONFIRMATION", "Unknown confirmation id. Call preview_order first.", 409);
    if (c.used) throw new DomainError("CONFIRMATION_USED", "This confirmation id was already used.", 409);
    if (c.expired) throw new DomainError("CONFIRMATION_EXPIRED", "The preview expired. Call preview_order again.", 409);
    if (c.revoked) throw new DomainError("INVALID_CONFIRMATION", "A newer change replaced this preview. Call preview_order again.", 409);

    const { profile, cart, total, eta } = await checkout(q, userId);
    if (cartHash(cart.restaurant.id, cart.items, addressLine(profile)) !== c.cart_hash)
      throw new DomainError("CART_CHANGED", "The cart changed after the preview. Call preview_order again.", 409);
    if (total > config.highValueThreshold && !ackHighValue)
      throw new DomainError("HIGH_VALUE_CONFIRMATION_REQUIRED",
        `This order is ₹${total}, above ₹${config.highValueThreshold}. Ask the user to confirm the amount again, then retry with acknowledge_high_value=true.`,
        409, { total });

    const claimed = await q.query("UPDATE confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [confirmationId]);
    if (!claimed.length) throw new DomainError("CONFIRMATION_USED", "This confirmation id was already used.", 409);
    const id = newId("ord");
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, status, total, eta_minutes, address, next_transition_at)
       VALUES ($1,$2,$3,$4,'PLACED',$5,$6,$7, now() + ($8 || ' seconds')::interval)`,
      [id, userId, cart.restaurant.id, confirmationId, total, eta, addressLine(profile), String(config.simStepSeconds)],
    );
    for (const i of cart.items)
      await q.query("INSERT INTO order_items (order_id, dish_id, name, price, quantity, added_by) VALUES ($1,$2,$3,$4,$5,$6)",
        [id, i.id, i.name, i.price, i.quantity, i.added_by]);
    await q.query("INSERT INTO order_events (order_id, status) VALUES ($1,'PLACED')", [id]);
    await q.query("DELETE FROM carts WHERE user_id = $1", [userId]);
    return id;
  });
  const order = await trackOrder(db, userId, orderId);
  publish(userId, { type: "cart" });
  publish(userId, { type: "order", order_id: orderId, status: "PLACED", restaurant: order.restaurant_name, at: order.placed_at });
  return order;
}

export async function trackOrder(q: Queryable, userId: string, orderId?: string) {
  const [o] = await q.query<any>(
    `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.user_id = $1 ${orderId ? "AND o.id = $2" : ""} ORDER BY o.placed_at DESC LIMIT 1`,
    orderId ? [userId, orderId] : [userId],
  );
  if (!o) throw notFound(orderId ? `Order ${orderId}` : "Order");
  const items = await q.query<{ dish_id: string; name: string; price: number; quantity: number; added_by: string }>(
    "SELECT dish_id, name, price, quantity, added_by FROM order_items WHERE order_id = $1", [o.id]);
  const events = await q.query<{ status: string; at: Date }>("SELECT status, at FROM order_events WHERE order_id=$1 ORDER BY id", [o.id]);
  const done = o.status === "DELIVERED" || o.status === "CANCELLED";
  const elapsed = Math.floor((Date.now() - new Date(o.placed_at).getTime()) / 60000);
  return {
    order_id: o.id as string,
    status: o.status as string,
    restaurant_id: o.restaurant_id as string,
    restaurant_name: o.restaurant_name as string,
    items,
    total: o.total as number,
    eta_minutes: o.eta_minutes as number,
    minutes_remaining: done ? 0 : Math.max(0, o.eta_minutes - elapsed),
    deliver_to: o.address as string,
    placed_at: new Date(o.placed_at).toISOString(),
    can_cancel: CANCELLABLE.includes(o.status),
    timeline: events.map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
  };
}

export async function listOrders(q: Queryable, userId: string, limit = 10) {
  const rows = await q.query<{ id: string }>("SELECT id FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT $2", [userId, limit]);
  return Promise.all(rows.map((r) => trackOrder(q, userId, r.id)));
}

export async function cancelOrder(db: Db, userId: string, orderId: string) {
  const order = await db.tx(async (q) => {
    const current = await trackOrder(q, userId, orderId);
    const changed = await q.query(
      "UPDATE orders SET status='CANCELLED', next_transition_at=NULL WHERE id=$1 AND user_id=$2 AND status IN ('PLACED','ACCEPTED') RETURNING id",
      [orderId, userId]);
    if (!changed.length)
      throw new DomainError("NOT_CANCELLABLE", `Order is ${current.status}; it can only be cancelled before preparation starts.`, 409);
    await q.query("INSERT INTO order_events (order_id, status) VALUES ($1,'CANCELLED')", [orderId]);
    return trackOrder(q, userId, orderId);
  });
  publish(userId, { type: "order", order_id: orderId, status: "CANCELLED", restaurant: order.restaurant_name, at: new Date().toISOString() });
  return order;
}

/** Advance every due order by one step. */
export async function tick(db: Db): Promise<void> {
  // Latest status first so one tick never moves an order two steps.
  for (let i = FLOW.length - 2; i >= 0; i--) {
    const next = FLOW[i + 1]!;
    const moved = await db.query<{ id: string; user_id: string }>(
      `UPDATE orders SET status = $2, next_transition_at = CASE WHEN $2 = 'DELIVERED' THEN NULL ELSE now() + ($3 || ' seconds')::interval END
        WHERE status = $1 AND next_transition_at <= now() RETURNING id, user_id`,
      [FLOW[i], next, String(config.simStepSeconds)]);
    for (const o of moved) {
      await db.query("INSERT INTO order_events (order_id, status) VALUES ($1,$2)", [o.id, next]);
      const t = await trackOrder(db, o.user_id, o.id);
      publish(o.user_id, { type: "order", order_id: o.id, status: next, restaurant: t.restaurant_name, at: new Date().toISOString() });
    }
  }
}

export function startSimulator(db: Db): () => void {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await tick(db); } catch (e) { console.error("simulator", e); } finally { busy = false; }
  }, 1000);
  timer.unref();
  return () => clearInterval(timer);
}
