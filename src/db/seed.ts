import { readFileSync } from "node:fs";
import { openDb, type Db } from "./db.ts";
import { sanitizeText } from "../domain/sanitize.ts";

const load = (f: string) => JSON.parse(readFileSync(new URL(`../../data/${f}`, import.meta.url), "utf8"));

/** Idempotent: seeds only when the catalogue is empty. */
export async function seed(db: Db): Promise<void> {
  const [{ n }] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM restaurants");
  if (n > 0) return;
  const restaurants: any[] = load("restaurants.json");
  const dishes: any[] = load("dishes.json");
  await db.tx(async (q) => {
    await insertMany(q, "restaurants",
      ["id","name","city","cuisine","description","description_safe","flagged","lat","lng","rating","open_hours","is_open","price_band"],
      restaurants.map((r) => {
        const d = sanitizeText(r.description);
        return [r.id, sanitizeText(r.name).text, r.city, r.cuisine, r.description, d.text, d.flagged, r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band];
      }));
    await insertMany(q, "dishes",
      ["id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price","prep_minutes","rating"],
      dishes.map((d) => [d.id, d.restaurant_id, sanitizeText(d.name).text, d.veg_type, d.jain_friendly, d.spice_level, JSON.stringify(d.allergens), d.price, d.prep_minutes, d.rating]));
  });
}

async function insertMany(q: { query: Db["query"] }, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    let p = 0;
    const values = chunk.map(() => `(${cols.map(() => `$${++p}`).join(",")})`).join(",");
    await q.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${values}`, chunk.flat());
  }
}

if (process.argv[1]?.endsWith("seed.ts")) {
  const db = await openDb();
  await seed(db);
  console.log("Seeded.");
  await db.close();
}
