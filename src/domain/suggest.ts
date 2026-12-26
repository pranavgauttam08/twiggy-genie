/** Suggestions from the time of day (IST) and the weather in the user's city (Open-Meteo, no key). */
import type { Db } from "../db/db.ts";
import { getProfile } from "./auth.ts";
import { search, type SearchFilters } from "./catalog.ts";
import { CITIES } from "./geo.ts";

const cache = new Map<string, { at: number; value: Weather | null }>();
interface Weather { temp: number; raining: boolean }

async function weather(city: string): Promise<Weather | null> {
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit.value;
  let value: Weather | null = null;
  try {
    const { lat, lng } = CITIES[city]!; // city centre only, never the user's own location
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`, { signal: AbortSignal.timeout(2500) });
    const json: any = await res.json();
    value = { temp: Math.round(json.current.temperature_2m), raining: json.current.precipitation > 0.1 };
  } catch {
    value = null;
  }
  cache.set(city, { at: Date.now(), value });
  return value;
}

export function pickTheme(hour: number, w: Weather | null): { title: string; prompt: string; filters: SearchFilters } {
  if (w?.raining) return { title: "Rainy-day comfort", prompt: "something spicy and hot", filters: { min_spice: 4 } };
  if (hour >= 5 && hour < 11) return { title: "Breakfast picks", prompt: "a light breakfast", filters: { category: "breakfast" } };
  if (w && w.temp >= 32) return { title: "Beat the heat", prompt: "something light", filters: { category: "light" } };
  if (hour >= 15 && hour < 18) return { title: "Tea-time sweet", prompt: "a dessert", filters: { category: "dessert" } };
  if (hour >= 22 || hour < 5) return { title: "Late-night cravings", prompt: "something quick", filters: { sort: "eta" } };
  return hour < 15
    ? { title: "Lunch favourites", prompt: "a good lunch", filters: {} }
    : { title: "Dinner favourites", prompt: "a tasty dinner", filters: {} };
}

export async function suggestions(db: Db, userId: string) {
  const profile = await getProfile(db, userId);
  const w = await weather(profile.city);
  const hour = new Date(Date.now() + 5.5 * 3600_000).getUTCHours();
  const theme = pickTheme(hour, w);
  const found = await search(db, profile, { ...theme.filters, max_price: profile.default_budget, limit: 4, dishes_per_restaurant: 1 });
  return {
    title: theme.title,
    prompt: theme.prompt,
    weather: w,
    city: profile.city,
    dishes: found.results.map((r) => ({ ...r.dishes[0]!, restaurant_name: r.name })),
  };
}
