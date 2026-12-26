# 🧞 Twiggy Genie

Order food from Twiggy's own chat or from any MCP-capable assistant. Allergies, diet, budget and
confirmation are enforced by the server, not by a prompt.

**Live demo:** _add the deployed URL here_ · **MCP endpoint:** `<url>/mcp`

## Quick start

Needs Node 22 or newer. No database or API key is required to try it.

```bash
npm install
npm run build
npm start            # http://localhost:3000
```

- **Database:** with no `DATABASE_URL` it runs an embedded Postgres (PGlite) in `./.data`. Set `DATABASE_URL` for Neon, Supabase or any Postgres. The dataset is seeded on first start.
- **LLM:** copy `.env.example` to `.env` and set one of `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`. With none, Genie uses a built-in deterministic planner; it also takes over if the model API fails.

| Script | What it does |
|---|---|
| `npm test` | 45 tests: rules, MCP traps, multi-turn agent, hostile-model, both LLM adapters |
| `npm run eval` | End-to-end eval over the sample intents |
| `npm run typecheck` / `npm run build` / `npm run dev` | As named |

## Get a test token

```bash
curl -s -X POST http://localhost:3000/api/eval/token -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tg_eval_…"}   a fresh, isolated user; use as the MCP bearer token
```

`diet`: `veg | jain | eggetarian | nonveg`. `city`: Bengaluru, Chennai, Delhi, Hyderabad, Mumbai or Pune. Tokens last 48 hours.
Signed-in users can also create a 90-day token from **Connect assistant** in the web app.

## Connect an MCP client

Streamable HTTP at `/mcp`, `Authorization: Bearer <token>`.

**Claude Code**
```bash
claude mcp add --transport http twiggy http://localhost:3000/mcp --header "Authorization: Bearer <token>"
```

**Cursor** (`~/.cursor/mcp.json`)
```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through `mcp-remote`)
```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${TWIGGY_AUTH}"], "env": { "TWIGGY_AUTH": "Bearer <token>" } } } }
```

**MCP Inspector**
```bash
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer <token>" --method tools/list
```

## MCP tools

All have typed input and output schemas. None accepts a user id, address or profile change.

| Tool | Notes |
|---|---|
| `search_restaurants` | Query, cuisine, category, veg, price, rating, ETA, spice. Unsafe dishes are excluded and counted. |
| `get_menu` | Safe dishes only |
| `add_to_cart` | Refuses closed restaurants, allergen or diet conflicts, other cities, `max_total` overruns |
| `update_cart_item` | Change quantity; 0 removes |
| `view_cart` | |
| `preview_order` | Returns a `confirmation_id` (10 minutes, single use) |
| `place_order` | Needs that id; above ₹2,000 also needs `acknowledge_high_value` |
| `track_order`, `cancel_order` | Cancel only before preparation |
| `get_usual`, `get_profile` | Preference memory; read-only profile |

## Guardrails (in code)

- **Allergens and diet:** one pure function ([src/domain/safety.ts](src/domain/safety.ts)) used by search, menu, add, preview and place. Tool arguments can only tighten a profile. Dish names are checked as a second layer in case a tag is missing.
- **Confirmation:** `place_order` rejects ids that are unknown, someone else's, used, expired, superseded, or whose cart, price or address has changed. It re-runs every rule inside the same transaction.
- **Genie cannot order by itself:** the model is never given `place_order`. Code calls it only when the user's next message after a preview is a plain yes; above ₹2,000 it takes two.
- **Injected restaurant text:** instruction-like sentences are stripped before storage is exposed, and no tool can change an address or profile even if a model is fooled.

## Evals

`npm run eval` creates a fresh user per intent, chats with Genie over HTTP, answers "yes" to previews, and grades carts and orders against the **raw dataset files**, not the app's safety code. `--provider=rules`, `--limit=N`, `--set=heldout`, `--base=https://…` are supported. Full transcripts land in `evals/results/`.

| Run (deterministic planner, no LLM) | 40 sample intents | 12 held-out paraphrases |
|---|---|---|
| Task success | 40/40 | 12/12 |
| Constraint violations | 0 | 0 |
| Avg tool calls per intent | 4.2 | 4.3 |
| Avg / p95 first reply | ~25 ms / ~40 ms | ~30 ms / ~65 ms |
| Model cost | $0 | $0 |

**Read these numbers with care.**
- The planner was built while looking at the 40 sample intents, so 40/40 shows the rules hold, not that it understands arbitrary language.
- The held-out set was written afterwards and passed on its first run. Reading its transcripts still showed two weaknesses the grader missed ("crab masala" was declined without saying why; "fiery" was not read as spicy). Both are fixed, so that set is no longer unseen.
- **LLM results are not included yet.** Run `npm run eval` with a key to produce them; the report adds tokens and cost.
- 11 of the 40 intents ask for something the dataset cannot satisfy in that city (for example, there is no paneer biryani in Pune). For those, success means saying so, ordering nothing, and offering a real alternative. The report lists the count.

**A failure and what changed.** The first run scored 35/40. All five were requests with nothing matching; Genie replied "Want me to relax one of those?" and offered nothing. It now names the closest safe options with prices, and "add the first one" is resolved by code.

## Bonus features

- **Voice** in and out (mic and speaker buttons; browser speech APIs, `en-IN`)
- **Hinglish** ("mujhe teekha paneer chahiye, 300 ke andar, bina mungfali")
- **Group orders:** share a link; friends add dishes under their own diet and allergies
- **Suggestions** by time of day and live weather (Open-Meteo, city centre only)
- **Your usual** from past orders
- **Live tracking** pushed into the chat over SSE

## Deploy

`Dockerfile`, `render.yaml` and `docker-compose.yml` are included. On Render: create a Blueprint from this repo, set `DATABASE_URL` (Neon free tier works) and one LLM key. Run a single instance: order events and the simulator live in the server process.

## Known limits

- `is_open` is the authority for closed restaurants. Set `ENFORCE_OPEN_HOURS=true` to also apply `open_hours` in IST.
- Delivery ETA uses straight-line distance at 20 km/h; without a shared location, the city centre is used.
- MCP auth is bearer tokens, not OAuth, so clients need header support (or `mcp-remote`).
- Chat messages are not re-rendered after a page reload (the conversation state is kept on the server).

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.
