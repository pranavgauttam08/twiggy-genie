import type { Queryable } from "../db/db.ts";
import type { Profile } from "./auth.ts";
import { acceptingOrders, travelMinutes } from "./geo.ts";
import { notFound } from "./errors.ts";
import { tighten, violations, type Constraints, type Diet } from "./safety.ts";

export interface RestaurantRow {
  id: string; name: string; city: string; cuisine: string; description_safe: string; flagged: boolean;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface DishRow {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

export type Category = "dessert" | "light" | "chinese" | "biryani" | "breakfast";
const CATEGORY_NAMES: Record<Category, RegExp> = {
  dessert: /gulab jamun|rasmalai|brownie|custard|chikki/i,
  light: /idli|khichdi|salad|sprouts|custard|grilled chicken bowl|upma|lemon rice|jeera rice|masala dosa/i,
  chinese: /noodles|manchurian|chilli paneer|schezwan|fried rice|kung pao/i,
  biryani: /biryani/i,
  breakfast: /dosa|idli|vada|upma|paratha/i,
};

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  category?: Category;
  veg_only?: boolean;
  min_price?: number;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  diet?: Diet;
  exclude_allergens?: string[];
  restaurant_id?: string;
  sort?: "relevance" | "eta" | "price" | "rating";
  limit?: number;
  dishes_per_restaurant?: number;
}

export const profileConstraints = (p: Profile): Constraints => ({ diet: p.diet, allergens: p.allergens });

export function dishView(d: DishRow, travel: number) {
  return {
    dish_id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    rating: d.rating,
    eta_minutes: d.prep_minutes + travel,
  };
}

function restaurantView(r: RestaurantRow, p: Profile) {
  return {
    restaurant_id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    price_band: r.price_band,
    is_open: acceptingOrders(r),
    open_hours: r.open_hours,
    delivers_to_you: r.city === p.city,
    travel_minutes: travelMinutes(r, p),
    description: r.description_safe,
  };
}

const stem = (t: string) => (t.length > 3 ? t.replace(/s$/, "") : t);

/** Search dishes deliverable to the user. Unsafe dishes are never returned, only counted. */
export async function search(q: Queryable, profile: Profile, f: SearchFilters) {
  const constraints = tighten(profileConstraints(profile), {
    diet: f.diet ?? (f.veg_only ? "veg" : undefined),
    allergens: f.exclude_allergens,
  });
  const restaurants = await q.query<RestaurantRow>("SELECT * FROM restaurants WHERE city = $1", [profile.city]);
  const byId = new Map(
    restaurants
      .filter((r) => acceptingOrders(r))
      .filter((r) => !f.restaurant_id || r.id === f.restaurant_id)
      .filter((r) => !f.cuisine || r.cuisine.toLowerCase() === f.cuisine.toLowerCase() || f.cuisine.toLowerCase() === "chinese")
      .filter((r) => !f.min_rating || r.rating >= f.min_rating - 1e-6)
      .map((r) => [r.id, r]),
  );
  const dishes = byId.size
    ? await q.query<DishRow>(
        "SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = $1 ORDER BY d.id",
        [profile.city],
      )
    : [];

  // Assistants often put the whole request in the query. Meal times and diet words are not dish names.
  const FILLER = /^(a|an|the|some|me|for|with|food|meal|lunch|dinner|snack|something|anything|dish|option|veg|vegetarian|jain|under|please)$/;
  const tokens = (f.query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem).filter((t) => !FILLER.test(t));
  const chinese = f.category === "chinese" || f.cuisine?.toLowerCase() === "chinese";
  const category: Category | undefined = chinese ? "chinese" : f.category;

  let excludedUnsafe = 0;
  const excludedExamples = new Set<string>();
  const grouped = new Map<string, DishRow[]>();
  for (const d of dishes) {
    const r = byId.get(d.restaurant_id);
    if (!r) continue;
    const travel = travelMinutes(r, profile);
    if (tokens.length) {
      const dishName = d.name.toLowerCase();
      const context = `${r.name} ${r.cuisine}`.toLowerCase();
      // Every word must match the dish, or the query names a restaurant or cuisine. A single food word
      // like "biryani" must not match every dish of a restaurant that happens to be called that.
      const namesPlace = (tokens.length > 1 || /^(seafood|healthy|dessert|chinese)$/.test(tokens[0]!)) && tokens.every((t) => context.includes(t));
      if (!tokens.every((t) => dishName.includes(t)) && !namesPlace) continue;
    }
    if (category && !CATEGORY_NAMES[category].test(d.name)) continue;
    if (f.min_price != null && d.price < f.min_price) continue;
    if (f.max_price != null && d.price > f.max_price) continue;
    if (f.min_spice != null && d.spice_level < f.min_spice) continue;
    if (f.max_spice != null && d.spice_level > f.max_spice) continue;
    if (f.max_eta_minutes != null && d.prep_minutes + travel > f.max_eta_minutes) continue;
    if (violations(d, constraints).length) {
      excludedUnsafe++;
      excludedExamples.add(d.name.replace(/ \(.*\)$/, ""));
      continue;
    }
    (grouped.get(r.id) ?? grouped.set(r.id, []).get(r.id)!).push(d);
  }

  const sort = f.sort ?? "relevance";
  const results = [...grouped].map(([id, list]) => {
    const r = byId.get(id)!;
    const travel = travelMinutes(r, profile);
    list.sort((a, b) =>
      sort === "price" ? a.price - b.price
      : sort === "eta" ? a.prep_minutes - b.prep_minutes
      : b.rating - a.rating || a.price - b.price);
    const top = list.slice(0, f.dishes_per_restaurant ?? 3).map((d) => dishView(d, travel));
    return {
      ...restaurantView(r, profile),
      eta_minutes: Math.min(...list.map((d) => d.prep_minutes)) + travel,
      matching_dishes: list.length,
      dishes: top,
    };
  });
  results.sort((a, b) =>
    sort === "price" ? a.dishes[0]!.price - b.dishes[0]!.price
    : sort === "eta" ? a.eta_minutes - b.eta_minutes
    : sort === "rating" ? b.rating - a.rating
    : b.rating + b.dishes[0]!.rating - (a.rating + a.dishes[0]!.rating) || a.eta_minutes - b.eta_minutes);

  return {
    results: results.slice(0, f.limit ?? 8),
    total_matches: results.length,
    excluded_unsafe: excludedUnsafe,
    excluded_examples: [...excludedExamples].slice(0, 5),
    applied: { city: profile.city, diet: constraints.diet, exclude_allergens: constraints.allergens },
  };
}

export async function getRestaurant(q: Queryable, id: string): Promise<RestaurantRow> {
  const [r] = await q.query<RestaurantRow>("SELECT * FROM restaurants WHERE id = $1", [id]);
  if (!r) throw notFound(`Restaurant ${id}`);
  return r;
}

export async function getMenu(
  q: Queryable,
  profile: Profile,
  restaurantId: string,
  extra: { diet?: Diet; exclude_allergens?: string[] } = {},
) {
  const r = await getRestaurant(q, restaurantId);
  const constraints = tighten(profileConstraints(profile), { diet: extra.diet, allergens: extra.exclude_allergens });
  const all = await q.query<DishRow>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [restaurantId]);
  const safe = all.filter((d) => violations(d, constraints).length === 0);
  const travel = travelMinutes(r, profile);
  return {
    restaurant: restaurantView(r, profile),
    dishes: safe.map((d) => dishView(d, travel)),
    hidden_unsafe: all.length - safe.length,
    applied: { diet: constraints.diet, exclude_allergens: constraints.allergens },
  };
}
