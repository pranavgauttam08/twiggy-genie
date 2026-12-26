/**
 * Deterministic reading of a user message (English + common Hinglish). The harness uses it to
 * enforce what the user said (allergens, diet, budget, yes/no) regardless of what a model does.
 */
import { normalizeAllergens, type Diet } from "../domain/safety.ts";

export interface Vocabulary {
  foodWords: Set<string>;
  restaurants: string[];
}

export interface Intent {
  text: string;
  affirm: boolean;
  negate: boolean;
  diet?: Diet;
  allergens: string[];
  maxTotal?: number;
  maxEta?: number;
  quantity?: number;
  oneMore: boolean;
  spice?: "mild" | "spicy";
  category?: "dessert" | "light" | "chinese" | "breakfast";
  cuisine?: string;
  dishQuery?: string;
  restaurant?: string;
  reference: boolean;
  swap: boolean;
  remove: boolean;
  add: boolean;
  checkout: boolean;
  cancelOrder: boolean;
  track: boolean;
  usual: boolean;
  /** "add the second one": index into the options last offered. */
  pick?: number;
  vague: boolean;
  hinglish: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, das: 10, couple: 2,
};

const ALLERGEN_WORDS: Record<string, string> = {
  dairy: "dairy", milk: "dairy", lactose: "dairy", doodh: "dairy",
  gluten: "gluten", wheat: "gluten",
  soy: "soy", soya: "soy",
  peanut: "peanut", peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut", mungfali: "peanut", moongfali: "peanut",
  "tree nut": "tree_nut", "tree nuts": "tree_nut", cashew: "tree_nut", cashews: "tree_nut", kaju: "tree_nut", almond: "tree_nut", almonds: "tree_nut", badam: "tree_nut",
  nut: "nuts", nuts: "nuts",
  egg: "egg", eggs: "egg", anda: "egg", ande: "egg",
  shellfish: "shellfish", prawn: "shellfish", prawns: "shellfish", shrimp: "shellfish", crab: "shellfish", seafood: "shellfish",
};
const A = Object.keys(ALLERGEN_WORDS).sort((a, b) => b.length - a.length).join("|");
const LIST = `((?:${A})(?:\\s*(?:,|and|or|&|aur)\\s*(?:no\\s+)?(?:${A}))*)`;
const ALLERGEN_PATTERNS = [
  new RegExp(`\\b(?:allergic to|allergy to|no|without|avoid|bina|hold the)\\s+(?:any\\s+)?${LIST}\\b(?!\\s+(?:fried|biryani|curry))`, "g"),
  new RegExp(`\\b${LIST}[\\s-]*(?:free\\b|allergy\\b|allergies\\b|allergic\\b|nahi\\b|mat\\b|se allergy\\b)`, "g"),
];

export function parseIntent(raw: string, vocab: Vocabulary): Intent {
  const text = raw.normalize("NFKC").trim();
  let s = ` ${text.toLowerCase().replace(/[’']/g, "'")} `;

  const affirm = /^\s*(?:yes|yep|yeah|yup|sure|ok|okay|confirm(?:ed)?|go ahead|do it|place (?:it|the order|my order)|haan?(?: ji)?|theek hai|kar do|order kar do|हाँ|हां)(?:[\s,.!]+(?:yes|please|pls|go ahead|confirm(?:ed)?|place (?:it|the order|my order)|do it|kar do|haan))*[\s.!]*$/.test(s.trim());
  const negate = /^\s*(?:no|nope|nah|don't|do not|stop|wait|not now|nahi|nahin|mat karo|cancel(?: it| that)?)\b/.test(s.trim());
  const hinglish = /\b(chahiye|mujhe|kuch|khana|teekha|tikha|bina|nahi|haan|accha|meetha|jaldi|karo|kar do|ke andar|se kam|wala|do plate|ek)\b/.test(s);

  let restaurant: string | undefined;
  for (const name of vocab.restaurants) {
    if (s.includes(name.toLowerCase())) {
      restaurant = name;
      s = s.replace(name.toLowerCase(), " ");
      break;
    }
  }
  if (!restaurant) {
    const m = /\bfrom ([a-z]+(?: [a-z]+)? \d{1,3})\b/.exec(s) ?? /\bfrom ([a-z][a-z ]+?)'s\b/.exec(s) ?? /\b([a-z]+)'s usual\b/.exec(s);
    if (m) {
      restaurant = m[1];
      s = s.replace(m[1]!, " ");
    }
  }

  const allergens = new Set<string>();
  for (const re of ALLERGEN_PATTERNS) {
    s = s.replace(re, (_m, list: string) => {
      for (const w of list.split(/\s*(?:,|\band\b|\bor\b|&|\baur\b)\s*(?:no\s+)?/)) {
        const a = ALLERGEN_WORDS[w.trim()];
        if (a) normalizeAllergens([a]).forEach((x) => allergens.add(x));
      }
      return " ";
    });
  }

  let diet: Diet | undefined;
  if (/\bjain\b/.test(s)) diet = "jain";
  else if (/\beggetarian\b/.test(s)) diet = "eggetarian";
  else if (/\b(?:vegetarian|shakahari|pure veg)\b|(?<!non[\s-])\bveg\b/.test(s)) diet = "veg";

  let maxEta: number | undefined;
  s = s.replace(/\b(?:(?:in|within|under|less than)\s+)?(\d{1,3})\s*(?:min(?:ute)?s?)\b(?:\s*(?:mein|me|ke andar))?/g, (_m, n) => {
    maxEta = Number(n);
    return " ";
  });
  let maxTotal: number | undefined;
  const money = "(?:₹|rs\\.?|inr|rupees?)?\\s*";
  s = s.replace(new RegExp(`(?:\\b(?:under|below|within|less than|upto|up to|max(?:imum)?(?: of)?|budget(?: of| is|:)?)\\s*${money}|₹\\s*)(\\d{2,6})(?:\\s*(?:rupees|rs|bucks))?`, "g"), (_m, n) => {
    maxTotal = Number(n);
    return " ";
  });
  s = s.replace(/₹?\s*(\d{2,6})\s*(?:rs|rupees)?\s*(?:ke andar|se kam|tak|or less)\b/g, (_m, n) => {
    maxTotal = Number(n);
    return " ";
  });

  const oneMore = /\b(?:one more|another one|ek aur)\b/.test(s);
  let quantity: number | undefined;
  const words = Object.keys(NUMBER_WORDS).join("|");
  const q =
    new RegExp(`\\b(?:for|make (?:it|that)|make them)\\s+(\\d{1,2}|${words})\\b`).exec(s) ??
    new RegExp(`\\b(\\d{1,2}|${words.replace("|do|", "|")})\\s+(?:x\\s*)?(?:plates?|portions?|servings?|people|of\\b|[a-z]+\\s*(?:biryani|dosa|roll|thali|paratha)s?|biryanis?|dosas?|rolls?|thalis?|parathas?|gulab|rasmalai|brownies?|idli|vada|pav)`).exec(s) ??
    /\b(do|ek|teen) (?=plate|biryani|dosa|chicken|paneer|veg)/.exec(s) ??
    // "order 10 paneer butter masala", "two masala dosas"
    new RegExp(`(?:^\\s*|\\b(?:order|get|want|add|send|bring|need)\\s+(?:me\\s+)?)(\\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)\\s+(?=[a-z])`).exec(s);
  if (q) quantity = /^\d/.test(q[1]!) ? Number(q[1]) : NUMBER_WORDS[q[1]!];
  if (!quantity && /\bdouble (?:it|that)\b/.test(s)) quantity = 2;

  let spice: Intent["spice"];
  if (/\b(?:not (?:too |very )?spicy|less spicy|mild|non[\s-]spicy|kam (?:teekha|tikha|spicy))\b/.test(s)) spice = "mild";
  else if (/\b(?:spicy|fiery|teekha|tikha|chatpata)\b/.test(s)) spice = "spicy";

  const category: Intent["category"] =
    /\b(?:dessert|desserts|sweets?|something sweet|meetha)\b/.test(s) ? "dessert"
    : /\bchinese\b/.test(s) ? "chinese"
    : /\b(?:light|halka)\b/.test(s) ? "light"
    : /\b(?:breakfast|nashta)\b/.test(s) ? "breakfast"
    : undefined;
  const cuisine = /\b(south indian|north indian|street food|seafood|healthy)\b/.exec(s)?.[1];

  const tokens = s.split(/[^a-z]+/).filter(Boolean).map((t) => (t.length > 3 && t.endsWith("s") && !vocab.foodWords.has(t) ? t.slice(0, -1) : t));
  const found = tokens.filter((t, i) => vocab.foodWords.has(t) || (t === "veg" && vocab.foodWords.has((tokens[i + 1] ?? "").replace(/s$/, ""))));
  const dishQuery = found.length ? [...new Set(found)].join(" ") : undefined;

  const swap = /\b(?:swap|replace|switch|change|instead|badal)\b/.test(s);
  const remove = /\b(?:remove|delete|drop|take out|hata)\b/.test(s);
  const add = /\b(?:add|also|too|as well|plus|bhi)\b/.test(s);
  const reference = /\b(?:make (?:it|that|them)|double (?:it|that)|one more|another one|same again|ek aur)\b/.test(s);
  const cancelOrder = /\bcancel\b.*\border\b|^\s*cancel(?: it| that)?[\s.!]*$|order cancel/.test(s);
  const track = /\b(?:track|where(?:'s| is) my (?:order|food)|order status|status of|kahan|kitna time)\b/.test(s);
  const usual = /\b(?:usual|same as (?:last|before)|last order|reorder|hamesha wala)\b/.test(s);
  const checkout = /\b(?:checkout|check out|preview|show (?:me )?(?:the |my )?cart|order it|place (?:the |my )?order)\b/.test(s);
  const ordinal = /\b(first|1st|second|2nd|third|3rd|pehla|doosra|teesra)(?: one| option| wala)\b|\b(?:add|take|get) (?:the )?(first|second|third)\b/.exec(s);
  const ORDINALS: Record<string, number> = { first: 0, "1st": 0, pehla: 0, second: 1, "2nd": 1, doosra: 1, third: 2, "3rd": 2, teesra: 2 };
  const pick = ordinal ? ORDINALS[ordinal[1] ?? ordinal[2]!] : undefined;
  const vague =
    !dishQuery && !category && !cuisine && !diet && !restaurant && !maxTotal && !maxEta && !spice && !allergens.size &&
    /\b(?:something|anything|whatever|hungry|food|kuch|order|eat|khana|nice|good|tasty)\b/.test(s) &&
    !swap && !remove && !track && !cancelOrder && !usual && !checkout && !reference;

  return {
    text, affirm, negate, diet, allergens: [...allergens], maxTotal, maxEta, quantity, oneMore, spice, category, cuisine,
    dishQuery, restaurant, reference, swap, remove, add, checkout, cancelOrder, track, usual, pick, vague, hinglish,
  };
}

const GENERIC = new Set(["veg", "special", "regular", "combo", "bowl", "coastal", "of", "and", "the"]);

export function buildVocabulary(dishNames: string[], restaurants: string[]): Vocabulary {
  const foodWords = new Set<string>();
  for (const n of dishNames)
    for (const w of n.replace(/\(.*?\)/g, "").toLowerCase().split(/[^a-z]+/))
      if (w.length > 1 && !GENERIC.has(w)) foodWords.add(w);
  // Longest first so "Spice House 64" wins over a shorter prefix.
  return { foodWords, restaurants: [...restaurants].sort((a, b) => b.length - a.length) };
}
