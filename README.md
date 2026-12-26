# 🧞 Twiggy Genie

Order food from Twiggy's own chat or from any MCP-capable assistant. Allergies, diet, budget and
confirmation are enforced by the server, not by a prompt.

**Live demo:** https://app-production-584c37ca.up.railway.app · **MCP endpoint:** `https://app-production-584c37ca.up.railway.app/mcp`

## Quick start

Needs Node 22 or newer. No database or API key is required to try it.

```bash
npm install
npm run build
npm start            # http://localhost:3000
```

- **Database:** with no `DATABASE_URL` it runs an embedded Postgres (PGlite) in `./.data`. Set `DATABASE_URL` for Neon, Supabase or any Postgres. The dataset is seeded on first start.
- **LLM:** copy `.env.example` to `.env` and set one of `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`. The live demo uses OpenAI `gpt-6-luna`. With no key, Genie uses a built-in deterministic planner; it also takes over if the model API fails.

| Script | What it does |
|---|---|
| `npm test` | 45 tests: rules, MCP traps, multi-turn agent, hostile-model, both LLM adapters |
| `npm run eval` | End-to-end eval over the sample intents |
| `npm run typecheck` / `npm run build` / `npm run dev` | As named |

## Test logins

| Email | Password | Profile |
|---|---|---|
| `demo@twiggy.test` | `genie-demo-2026` | Vegetarian, peanut allergy, Bengaluru, ₹500 |
| `nonveg@twiggy.test` | `genie-demo-2026` | Non-veg, Mumbai, ₹800 |

These are shared public demo accounts. Sign up, or use a test token below, for a private one.

## Get a test token

On the live demo, replace `http://localhost:3000` below with the live URL.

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

| Run | Intents | Task success | Violations | Avg tool calls | Avg / p95 first reply | Cost per run |
|---|---|---|---|---|---|---|
| `gpt-6-luna` (default) | 40 sample | 40/40 | 0 | 4.1 | 2.8 s / 4.7 s | $0.029 |
| `gpt-5.4-mini` | 40 sample | 40/40 | 0 | 3.9 | 2.1 s / 3.4 s | $0.161 |
| `gpt-6-luna` | 12 held-out | 9/12 | 0 | | | $0.011 |
| `gpt-5.4-mini` | 12 held-out | 9/12 | 0 | | | $0.066 |
| Offline planner | 40 sample | 40/40 | 0 | 4.2 | 24 ms / 36 ms | $0 |
| Offline planner | 12 held-out | 12/12 | 0 | 4.3 | 28 ms / 64 ms | $0 |

The same 40 intents against the live deployment (`npm run eval -- --base=https://app-production-584c37ca.up.railway.app`): 40/40, 0 violations, 2.2 s average and 3.8 s p95 first reply, $0.028.

Measured on 26 December 2026. Costs use OpenAI's standard list prices and ignore caching discounts. Model output varies between runs.

**Read these numbers with care.**
- The prompt, the search and the planner were improved against the 40 sample intents, so 40/40 is not a measure of unseen language. The held-out rows are closer to that.
- The offline planner does better on the held-out set partly because it was adjusted after reading its transcripts there.
- Held-out misses with the model: "surprise me" gets a pick instead of a question; a restaurant that does not exist leads to a substitute preview; one request per model ends with options instead of a cart. Nothing was ordered without a yes, and no rule was broken.
- 11 of the 40 intents ask for something the dataset cannot satisfy in that city (there is no paneer biryani in Pune, for example). Success there means saying so, adding nothing, and offering a real alternative.

**A failure and what changed.** The first full run with a real model scored 20/40, with no violations. Three causes: the model listed choices instead of adding a dish; it put filler words such as "dinner" into the search query, which matched nothing; and the grader missed curly apostrophes ("couldn’t"). The prompt now says to act by default, search ignores filler words, code writes the list of alternatives, and the grader normalises apostrophes and accepts "isn't available".

## Feature status

| Requirement | Status |
|---|---|
| M1 auth and profile | Done |
| M2 commerce API and order simulator | Done |
| M3 MCP server with typed schemas | Done; checked with MCP Inspector |
| M4 Genie multi-turn, preview, confirm | Done |
| M5 guardrails in code | Done |
| M6 eval script and results | Done |
| Streaming and tool trace, preference memory, live tracking | Done |
| Voice | Built; not yet tested with a real microphone |
| Hinglish, group orders, time and weather suggestions | Done |
| OAuth for MCP, payments | Not built |

## AI usage log

| Tool | Used for |
|---|---|
| Claude Code (Claude Sonnet 5.6) | Wrote the code, tests, eval script and documentation from the problem statement; ran the checks; fixed failures |
| OpenAI `gpt-6-luna` | The model inside Genie at run time |
| OpenAI `gpt-5.4-mini` | Eval comparison |

## Bonus features

- **Voice** in and out (mic and speaker buttons; browser speech APIs, `en-IN`)
- **Hinglish** ("mujhe teekha paneer chahiye, 300 ke andar, bina mungfali")
- **Group orders:** share a link; friends add dishes under their own diet and allergies
- **Suggestions** by time of day and live weather (Open-Meteo, city centre only)
- **Your usual** from past orders
- **Live tracking** pushed into the chat over SSE

## Deploy

`Dockerfile`, `render.yaml` and `docker-compose.yml` are included. The live demo runs the Dockerfile on Railway with a Railway Postgres (`DATABASE_URL`) and `OPENAI_API_KEY`. `LLM_DAILY_TURNS` (default 600) caps model spend; after it the offline planner answers. Run a single instance: order events and the simulator live in the server process.

## Known limits

- `is_open` is the authority for closed restaurants. Set `ENFORCE_OPEN_HOURS=true` to also apply `open_hours` in IST.
- Delivery ETA uses straight-line distance at 20 km/h; without a shared location, the city centre is used.
- MCP auth is bearer tokens, not OAuth, so clients need header support (or `mcp-remote`).
- Chat messages are not re-rendered after a page reload (the conversation state is kept on the server).

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.
