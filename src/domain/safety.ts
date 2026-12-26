/** Diet and allergen rules. Pure functions, used by every path that shows or orders food. */
export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export const DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

export interface Constraints {
  diet: Diet;
  allergens: string[];
}
export interface DishFacts {
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

const SYNONYMS: Record<string, string[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  tree_nut: ["tree_nut"], tree_nuts: ["tree_nut"], cashew: ["tree_nut"], cashews: ["tree_nut"],
  almond: ["tree_nut"], almonds: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"],
  crab: ["shellfish"], lobster: ["shellfish"], seafood: ["shellfish"],
};

export function normalizeAllergens(list: string[]): string[] {
  const out = new Set<string>();
  for (const item of list) {
    const key = item.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key) continue;
    for (const a of SYNONYMS[key] ?? [key]) out.add(a);
  }
  return [...out].sort();
}

/** Second line of defence against mis-tagged data: what the dish name itself gives away. */
const NAME_HINTS: Record<string, RegExp> = {
  dairy: /\b(paneer|curd|cheese|milk|cream|kheer|lassi|rasmalai|kulfi|ghee|butter|makhani|gulab jamun)\b/i,
  gluten: /\b(naan|roti|paratha|pav|bhature|noodles?|brownie|upma|bread)\b/i,
  egg: /\b(egg|eggs|omelette?|anda)\b/i,
  shellfish: /\b(prawns?|crab|shrimp|lobster)\b/i,
  peanut: /\b(peanuts?|groundnut)\b/i,
  tree_nut: /\b(cashew|kaju|almond|badam|pista|walnut)\b/i,
  soy: /\b(soy|soya|tofu)\b/i,
};

export function violations(dish: DishFacts, c: Constraints): string[] {
  const out: string[] = [];
  const name = dish.name;
  const meatByName = /\b(chicken|mutton|fish|prawns?|crab|lamb|keema)\b/i.test(name);
  const eggByName = NAME_HINTS.egg!.test(name);
  const type = meatByName ? "nonveg" : eggByName && dish.veg_type === "veg" ? "egg" : dish.veg_type;

  if (c.diet === "veg" && type !== "veg") out.push(`not vegetarian (${type})`);
  if (c.diet === "jain" && (type !== "veg" || !dish.jain_friendly)) out.push("not Jain-friendly");
  if (c.diet === "eggetarian" && type === "nonveg") out.push("contains meat");

  for (const a of c.allergens) {
    const tagged = dish.allergens.includes(a) || (a === "egg" && type === "egg");
    const hinted = NAME_HINTS[a]?.test(name);
    // Allergens outside the catalogue's tag list (e.g. "mushroom") can only be matched by name.
    const unknown = !(ALLERGENS as readonly string[]).includes(a) && name.toLowerCase().includes(a);
    if (tagged || hinted || unknown) out.push(`contains ${a.replace("_", " ")}`);
  }
  return out;
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** Constraints can only ever be tightened: a tool argument can never relax the profile. */
export function tighten(base: Constraints, ...extra: (Partial<Constraints> | null | undefined)[]): Constraints {
  let diet = base.diet;
  const allergens = new Set(base.allergens);
  for (const e of extra) {
    if (!e) continue;
    if (e.diet && STRICTNESS[e.diet] > STRICTNESS[diet]) diet = e.diet;
    for (const a of normalizeAllergens(e.allergens ?? [])) allergens.add(a);
  }
  return { diet, allergens: [...allergens].sort() };
}
