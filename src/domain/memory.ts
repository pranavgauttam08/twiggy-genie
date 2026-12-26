import type { Queryable } from "../db/db.ts";
import { getProfile } from "./auth.ts";
import { profileConstraints, type DishRow } from "./catalog.ts";
import { violations } from "./safety.ts";

/** "Your usual": most-ordered dishes per restaurant, filtered to what is still safe and available. */
export async function getUsual(q: Queryable, userId: string, restaurantName?: string) {
  const profile = await getProfile(q, userId);
  const rows = await q.query<DishRow & { restaurant_name: string; times: number; typical_quantity: number; is_open: boolean; city: string }>(
    `SELECT d.*, r.name AS restaurant_name, r.is_open, r.city, count(*)::int AS times, round(avg(i.quantity))::int AS typical_quantity
       FROM order_items i
       JOIN orders o ON o.id = i.order_id AND o.status <> 'CANCELLED'
       JOIN dishes d ON d.id = i.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
      WHERE o.user_id = $1 AND i.added_by = ''
      GROUP BY d.id, r.id ORDER BY count(*) DESC, max(o.placed_at) DESC`,
    [userId]);
  const needle = restaurantName?.toLowerCase().replace(/['’]s\b/g, "").trim();
  return {
    usuals: rows
      .filter((r) => !needle || r.restaurant_name.toLowerCase().includes(needle))
      .filter((r) => r.is_open && r.city === profile.city && !violations(r, profileConstraints(profile)).length)
      .slice(0, 5)
      .map((r) => ({
        dish_id: r.id, name: r.name, restaurant_id: r.restaurant_id, restaurant_name: r.restaurant_name,
        price: r.price, times_ordered: r.times, typical_quantity: r.typical_quantity,
      })),
  };
}
