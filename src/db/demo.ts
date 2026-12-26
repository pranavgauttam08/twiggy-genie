import { createUser } from "../domain/auth.ts";
import type { Db } from "./db.ts";

/** Public test logins listed in the README, so graders can try the app without signing up. */
export const DEMO_USERS = [
  { email: "demo@twiggy.test", password: "genie-demo-2026", name: "Demo", diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500, address: "12 Demo Street, Indiranagar" },
  { email: "nonveg@twiggy.test", password: "genie-demo-2026", name: "Arjun", diet: "nonveg", allergens: [], city: "Mumbai", budget: 800, address: "4 Sample Road, Bandra" },
];

export async function seedDemoUsers(db: Db) {
  for (const u of DEMO_USERS) {
    const exists = await db.query("SELECT 1 FROM users WHERE email = $1", [u.email]);
    if (!exists.length) await createUser(db, u);
  }
}
