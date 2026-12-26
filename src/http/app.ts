import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Db } from "../db/db.ts";
import { newState, runTurn, type ChatState, type GenieDeps } from "../agent/genie.ts";
import type { LlmProvider } from "../agent/llm.ts";
import { authenticate, createUser, getProfile, issueToken, login, newId, revokeToken, updateProfile, type Principal } from "../domain/auth.ts";
import { addToCart, clearCart, updateItem, viewCart } from "../domain/cart.ts";
import { getMenu, search } from "../domain/catalog.ts";
import { DomainError } from "../domain/errors.ts";
import { subscribe } from "../domain/events.ts";
import { createGroup, groupAdd, groupMenu } from "../domain/groups.ts";
import { getUsual } from "../domain/memory.ts";
import { config } from "../config.ts";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from "../domain/orders.ts";
import { suggestions } from "../domain/suggest.ts";
import { bearer, mcpHandler } from "../mcp/http.ts";

const COOKIE = "tg_session";
const cookieToken = (req: Request) => new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "")?.[1];

type Authed = Request & { principal: Principal; token: string };

function rateLimit(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = req.ip ?? "?";
    let h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, (h = { n: 0, reset: now + windowMs }));
    if (++h.n > max) return next(new DomainError("RATE_LIMITED", "Too many requests, try again shortly.", 429));
    if (hits.size > 10_000) hits.clear();
    next();
  };
}

const Profile = z.object({
  diet: z.string().optional(),
  allergens: z.array(z.string().max(30)).max(20).optional(),
  city: z.string().max(40).optional(),
  budget: z.number().positive().max(100_000).optional(),
  address: z.string().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  name: z.string().max(80).optional(),
});

export function createApp(db: Db, llm: LlmProvider | null, selfUrl: () => string) {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(express.json({ limit: "100kb" }));
  app.all("/mcp", mcpHandler(db));
  app.get("/healthz", (_req, res) => res.json({ ok: true, llm: llm ? `${llm.name}:${llm.model}` : "rules" }));

  const deps: GenieDeps = { db, llm, mcpUrl: () => `${selfUrl()}/mcp` };
  const api = express.Router();
  app.use("/api", api);

  // Cross-site pages cannot send this content type without a CORS preflight, which we never grant.
  api.use((req, _res, next) => {
    if (req.method !== "GET" && !bearer(req) && !req.is("application/json") && req.method !== "DELETE")
      return next(new DomainError("BAD_REQUEST", "Send JSON", 415));
    next();
  });

  const auth = async (req: Request, _res: Response, next: NextFunction) => {
    const token = bearer(req) ?? cookieToken(req);
    const principal = await authenticate(db, token);
    if (!principal) return next(new DomainError("UNAUTHENTICATED", "Please log in.", 401));
    Object.assign(req, { principal, token });
    next();
  };
  /** Profile and token management need a web login: an assistant holding an MCP token cannot change them. */
  const sessionOnly = (req: Request, _res: Response, next: NextFunction) =>
    next((req as Authed).principal.kind === "session" ? undefined : new DomainError("FORBIDDEN", "Log in to the Twiggy app to do that.", 403));
  const uid = (req: Request) => (req as Authed).principal.userId;
  const param = (req: Request, name: string) => String(req.params[name]);

  const setSession = (res: Response, token: string) =>
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: res.req.secure, maxAge: 7 * 86400_000 });

  const authLimit = rateLimit(30, 60_000);
  api.post("/auth/register", authLimit, async (req, res) => {
    const body = Profile.extend({ email: z.email().max(200), password: z.string().min(8).max(200) }).parse(req.body);
    const id = await createUser(db, body);
    setSession(res, await issueToken(db, id, "session"));
    res.status(201).json(await getProfile(db, id));
  });
  api.post("/auth/login", authLimit, async (req, res) => {
    const body = z.object({ email: z.string().max(200), password: z.string().max(200) }).parse(req.body);
    const id = await login(db, body.email, body.password);
    setSession(res, await issueToken(db, id, "session"));
    res.json(await getProfile(db, id));
  });
  api.post("/auth/logout", async (req, res) => {
    const token = cookieToken(req);
    if (token) await revokeToken(db, token);
    res.clearCookie(COOKIE).json({ ok: true });
  });

  // Contract used by the graders: a fresh, isolated user with the given profile.
  api.post("/eval/token", rateLimit(600, 60_000), async (req, res) => {
    const body = Profile.parse(req.body ?? {});
    const id = await createUser(db, { ...body, email: `${newId("eval", 12)}@eval.twiggy.test`, name: "Eval User" });
    res.json({ token: await issueToken(db, id, "eval") });
  });

  api.get("/me", auth, async (req, res) => res.json(await getProfile(db, uid(req))));
  api.put("/me", auth, sessionOnly, async (req, res) => res.json(await updateProfile(db, uid(req), Profile.parse(req.body))));
  api.post("/tokens", auth, sessionOnly, async (req, res) => res.json({ token: await issueToken(db, uid(req), "mcp", "assistant") }));
  api.delete("/tokens", auth, sessionOnly, async (req, res) => {
    await db.query("DELETE FROM tokens WHERE user_id=$1 AND kind='mcp'", [uid(req)]);
    res.json({ ok: true });
  });

  // Commerce API
  const num = z.coerce.number().optional();
  const flag = z.enum(["true", "false"]).transform((v) => v === "true").optional();
  api.get("/restaurants", auth, async (req, res) => {
    const f = z.object({
      query: z.string().max(80).optional(), cuisine: z.string().max(40).optional(), veg_only: flag,
      min_price: num, max_price: num, min_rating: num, max_eta_minutes: num, min_spice: num, max_spice: num,
      sort: z.enum(["relevance", "eta", "price", "rating"]).optional(), limit: z.coerce.number().int().min(1).max(50).optional(),
    }).parse(req.query);
    res.json(await search(db, await getProfile(db, uid(req)), f));
  });
  api.get("/restaurants/:id/menu", auth, async (req, res) => res.json(await getMenu(db, await getProfile(db, uid(req)), param(req, "id"))));

  api.get("/cart", auth, async (req, res) => res.json(await viewCart(db, uid(req))));
  api.post("/cart/items", auth, async (req, res) => {
    const b = z.object({ dish_id: z.string(), quantity: z.number().int().optional(), replace_cart: z.boolean().optional() }).parse(req.body);
    res.json(await addToCart(db, uid(req), b));
  });
  api.patch("/cart/items/:dishId", auth, async (req, res) => {
    const b = z.object({ quantity: z.number().int(), added_by: z.string().optional() }).parse(req.body);
    res.json(await updateItem(db, uid(req), param(req, "dishId"), b.quantity, b.added_by));
  });
  api.delete("/cart", auth, async (req, res) => {
    await clearCart(db, uid(req));
    res.json(await viewCart(db, uid(req)));
  });

  api.post("/orders/preview", auth, async (req, res) => res.json(await previewOrder(db, uid(req))));
  api.post("/orders", auth, async (req, res) => {
    const b = z.object({ confirmation_id: z.string(), acknowledge_high_value: z.boolean().optional() }).parse(req.body);
    res.status(201).json(await placeOrder(db, uid(req), b.confirmation_id, b.acknowledge_high_value));
  });
  api.get("/orders", auth, async (req, res) => res.json(await listOrders(db, uid(req))));
  api.get("/orders/:id", auth, async (req, res) => res.json(await trackOrder(db, uid(req), param(req, "id"))));
  api.post("/orders/:id/cancel", auth, async (req, res) => res.json(await cancelOrder(db, uid(req), param(req, "id"))));

  api.get("/usual", auth, async (req, res) => res.json(await getUsual(db, uid(req))));
  api.get("/suggestions", auth, async (req, res) => res.json(await suggestions(db, uid(req))));

  // Group orders
  api.post("/groups", auth, async (req, res) => {
    const b = z.object({ restaurant_id: z.string() }).parse(req.body);
    res.json(await createGroup(db, uid(req), b.restaurant_id));
  });
  const guestLimit = rateLimit(60, 60_000);
  api.get("/groups/:code", guestLimit, async (req, res) => {
    const q = z.object({ diet: z.string().default("nonveg"), allergens: z.string().default("") }).parse(req.query);
    res.json(await groupMenu(db, param(req, "code"), q.diet, q.allergens.split(",").filter(Boolean)));
  });
  api.post("/groups/:code/items", guestLimit, async (req, res) => {
    const b = z.object({
      guest_name: z.string().max(40), diet: z.string(), allergens: z.array(z.string().max(30)).max(20),
      dish_id: z.string(), quantity: z.number().int().min(1),
    }).parse(req.body);
    res.json(await groupAdd(db, param(req, "code"), b));
  });

  const sse = (res: Response) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    return (data: unknown) => void res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // Live order tracking and cart updates
  api.get("/events", auth, (req, res) => {
    const send = sse(res);
    const off = subscribe(uid(req), send);
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    req.on("close", () => {
      clearInterval(ping);
      off();
    });
  });

  // Genie chat
  const busy = new Set<string>();
  const spent = { day: "", turns: 0 };
  const modelFor = () => {
    const day = new Date().toISOString().slice(0, 10);
    if (spent.day !== day) Object.assign(spent, { day, turns: 0 });
    return ++spent.turns > config.llmDailyTurns ? null : deps.llm;
  };
  api.post("/chat", auth, rateLimit(config.chatPerMinute, 60_000), async (req, res) => {
    const b = z.object({ message: z.string().trim().min(1).max(1000), chat_id: z.string().max(60).default("default") }).parse(req.body);
    const userId = uid(req);
    const key = `${userId}:${b.chat_id}`;
    // One turn at a time per chat, so two "yes" messages cannot race.
    if (busy.has(key)) throw new DomainError("BUSY", "Still working on your last message.", 409);
    busy.add(key);
    const send = sse(res);
    try {
      const [row] = await db.query<{ state: ChatState }>("SELECT state FROM chat_sessions WHERE user_id=$1 AND id=$2", [userId, b.chat_id]);
      const state = row?.state ?? newState();
      await runTurn({ ...deps, llm: modelFor() }, userId, (req as Authed).token, b.message, state, send);
      await db.query(
        `INSERT INTO chat_sessions (user_id,id,state) VALUES ($1,$2,$3)
         ON CONFLICT (user_id,id) DO UPDATE SET state=$3, updated_at=now()`,
        [userId, b.chat_id, JSON.stringify(state)]);
    } catch (e) {
      console.error("chat", e);
      send({ type: "error", message: "Something went wrong. Please try again." });
    } finally {
      busy.delete(key);
      res.end();
    }
  });

  api.use((_req, _res, next) => next(new DomainError("NOT_FOUND", "Not found", 404)));
  api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError)
      return void res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.details } });
    if (err instanceof z.ZodError)
      return void res.status(400).json({ error: { code: "BAD_REQUEST", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } });
    if ((err as { type?: string }).type === "entity.parse.failed")
      return void res.status(400).json({ error: { code: "BAD_REQUEST", message: "Invalid JSON" } });
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });

  const dist = fileURLToPath(new URL("../../dist", import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => res.sendFile(`${dist}/index.html`));
  }
  return app;
}
