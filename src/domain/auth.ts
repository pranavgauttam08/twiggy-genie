import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db, Queryable } from "../db/db.ts";
import { CITIES, canonicalCity } from "./geo.ts";
import { DomainError } from "./errors.ts";
import { DIETS, normalizeAllergens, type Diet } from "./safety.ts";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const newId = (prefix: string, bytes = 9) => `${prefix}_${randomBytes(bytes).toString("base64url")}`;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type TokenKind = "session" | "mcp" | "eval";
export interface Principal {
  userId: string;
  kind: TokenKind;
}
export interface Profile {
  user_id: string;
  name: string;
  email: string;
  diet: Diet;
  allergens: string[];
  default_budget: number;
  address: string;
  city: string;
  lat: number;
  lng: number;
}
export interface ProfileInput {
  diet?: string;
  allergens?: string[];
  budget?: number;
  address?: string;
  city?: string;
  lat?: number;
  lng?: number;
  name?: string;
}

async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scryptAsync(pw, salt, 64)).toString("hex")}`;
}
async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  const actual = await scryptAsync(pw, Buffer.from(salt!, "hex"), 64);
  return timingSafeEqual(actual, Buffer.from(hash!, "hex"));
}

export async function issueToken(db: Queryable, userId: string, kind: TokenKind, label = ""): Promise<string> {
  const token = `tg_${kind}_${randomBytes(32).toString("base64url")}`;
  const days = kind === "session" ? 7 : kind === "mcp" ? 90 : 2;
  await db.query(
    "INSERT INTO tokens (token_hash, user_id, kind, label, expires_at) VALUES ($1,$2,$3,$4, now() + ($5 || ' days')::interval)",
    [sha256(token), userId, kind, label, String(days)],
  );
  return token;
}

export async function authenticate(db: Queryable, token: string | undefined): Promise<Principal | null> {
  if (!token) return null;
  const [row] = await db.query<{ user_id: string; kind: TokenKind }>(
    "SELECT user_id, kind FROM tokens WHERE token_hash = $1 AND expires_at > now()",
    [sha256(token)],
  );
  return row ? { userId: row.user_id, kind: row.kind } : null;
}

export async function revokeToken(db: Queryable, token: string) {
  await db.query("DELETE FROM tokens WHERE token_hash = $1", [sha256(token)]);
}

function cleanProfile(input: ProfileInput, base?: Profile) {
  const spelled = (input.diet ?? base?.diet ?? "nonveg").toLowerCase().replace(/[\s_-]/g, "");
  const diet = (spelled === "vegetarian" ? "veg" : spelled === "nonvegetarian" ? "nonveg" : spelled) as Diet;
  if (!DIETS.includes(diet)) throw new DomainError("BAD_PROFILE", `diet must be one of ${DIETS.join(", ")}`);
  const rawCity = input.city ?? base?.city ?? "Bengaluru";
  const city = canonicalCity(rawCity);
  if (!city) throw new DomainError("BAD_PROFILE", `city must be one of ${Object.keys(CITIES).join(", ")}`);
  const budget = Math.round(input.budget ?? base?.default_budget ?? 500);
  if (!(budget > 0 && budget <= 100_000)) throw new DomainError("BAD_PROFILE", "budget must be between 1 and 100000");
  const moved = base && base.city !== city;
  const lat = input.lat ?? (moved ? undefined : base?.lat) ?? CITIES[city]!.lat;
  const lng = input.lng ?? (moved ? undefined : base?.lng) ?? CITIES[city]!.lng;
  return {
    diet,
    city,
    budget,
    lat,
    lng,
    allergens: input.allergens ? normalizeAllergens(input.allergens) : (base?.allergens ?? []),
    address: (input.address ?? base?.address ?? "").slice(0, 300),
  };
}

export async function createUser(
  db: Db,
  input: ProfileInput & { email: string; password?: string },
): Promise<string> {
  const p = cleanProfile(input);
  const id = newId("usr");
  const email = input.email.trim().toLowerCase();
  const hash = input.password ? await hashPassword(input.password) : null;
  await db.tx(async (q) => {
    const exists = await q.query("SELECT 1 FROM users WHERE email = $1", [email]);
    if (exists.length) throw new DomainError("EMAIL_TAKEN", "That email is already registered", 409);
    await q.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1,$2,$3,$4)", [
      id, email, (input.name || email.split("@")[0]!).slice(0, 80), hash,
    ]);
    await q.query(
      "INSERT INTO profiles (user_id,diet,allergens,default_budget,address,city,lat,lng) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [id, p.diet, JSON.stringify(p.allergens), p.budget, p.address, p.city, p.lat, p.lng],
    );
  });
  return id;
}

export async function login(db: Db, email: string, password: string): Promise<string> {
  const [u] = await db.query<{ id: string; password_hash: string | null }>(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [email.trim().toLowerCase()],
  );
  // Always run the KDF so response time does not reveal whether the email exists.
  const ok = await verifyPassword(password, u?.password_hash ?? `${"0".repeat(32)}:${"0".repeat(128)}`);
  if (!u?.password_hash || !ok) throw new DomainError("BAD_CREDENTIALS", "Wrong email or password", 401);
  return u.id;
}

export async function getProfile(db: Queryable, userId: string): Promise<Profile> {
  const [p] = await db.query<Profile>(
    "SELECT p.*, u.name, u.email FROM profiles p JOIN users u ON u.id = p.user_id WHERE p.user_id = $1",
    [userId],
  );
  if (!p) throw new DomainError("NOT_FOUND", "Profile not found", 404);
  return p;
}

export async function updateProfile(db: Db, userId: string, input: ProfileInput): Promise<Profile> {
  const base = await getProfile(db, userId);
  const p = cleanProfile(input, base);
  await db.query(
    "UPDATE profiles SET diet=$2, allergens=$3, default_budget=$4, address=$5, city=$6, lat=$7, lng=$8 WHERE user_id=$1",
    [userId, p.diet, JSON.stringify(p.allergens), p.budget, p.address, p.city, p.lat, p.lng],
  );
  if (input.name) await db.query("UPDATE users SET name=$2 WHERE id=$1", [userId, input.name.slice(0, 80)]);
  // Any preview made under the old profile (address, diet, allergens) is no longer valid.
  await db.query("UPDATE confirmations SET revoked = true WHERE user_id = $1 AND used_at IS NULL", [userId]);
  return getProfile(db, userId);
}
