# Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app<br/>chat · trace · cart · tracking]
    X[Claude / Cursor / Inspector]
  end
  subgraph Server[One Node process]
    R[REST Commerce API<br/>/api]
    A[Genie agent<br/>policy + tool loop]
    M[MCP server<br/>/mcp Streamable HTTP]
    D[Domain: auth · catalog · cart · orders · safety]
    S[Order simulator]
  end
  L[(LLM: Gemini / Groq /<br/>OpenRouter / Claude)]
  P[(Postgres or PGlite)]
  W -- cookie, SSE --> R
  R --> A
  A -- MCP over HTTP, user's token --> M
  A <--> L
  X -- bearer token --> M
  R --> D
  M --> D
  S --> D
  D --> P
```

Genie is an ordinary MCP client of the same server external assistants use, so there is one set of tools and one set of rules.

## Where each decision is made

| Decision | Made by | Why |
|---|---|---|
| Which dish to pick, how to phrase it | Model (or planner) | Judgement; a mistake is visible in the preview |
| Allergens, diet, closed, city, budget cap | Domain layer | Must hold for any client, including a hostile one |
| Whether an order may be placed | Confirmation row in the database | Single use, expiring, bound to cart and address |
| Whether the user said yes | Genie harness | The model never receives `place_order` |
| Second confirmation above ₹2,000 | `place_order` flag, set by the harness | Two separate user turns |
| What the order summary says | Rendered from `preview_order` data | The model cannot misstate the total |

## Why the confirmation id lives in code

A prompt saying "ask before ordering" is a request; an injected restaurant description or a long conversation can argue with it. A server-side id cannot be argued with. `preview_order` stores a hash of the restaurant, items, prices and delivery address. `place_order`, in one transaction with a per-user row lock, checks owner, expiry, use, revocation and hash, re-runs every safety rule, then claims the id with a conditional update. `orders.confirmation_id` is unique as a last backstop.

**What the id does not prove:** that a human agreed. An external assistant could call preview and place back to back. The server tells it not to (tool descriptions, `next_step`, destructive-tool annotation so clients prompt), and Genie enforces the yes in code. A third-party client's own consent step is outside this server's control.

## Ask or act

Code decides the clear cases before any model call:
1. Plain "yes" right after a preview → place it (twice above ₹2,000).
2. "make it two" with an empty cart → ask what.
3. Nothing to search on ("something nice") → one question, once per chat.
4. A named restaurant that does not exist, or a dish that is unavailable or unsafe → offer options, add nothing.

Otherwise the model acts: a wrong guess costs one correction, because nothing is ordered without the preview and yes.

## Conversation state

Stored per user and chat: recent text turns, stated allergens and diet (they only accumulate), stated budget and ETA, the pending confirmation, and the last offered options. Stated limits are injected into every tool call. An allergy mentioned after items are in the cart removes them.

## Untrusted text

Layers, weakest to strongest: a system-prompt instruction; a sanitiser that cuts instruction-like sentences from restaurant text; tool design (no tool can change address, profile or budget, and MCP tokens are refused by the profile API); and code-only order placement. The sanitiser is pattern-based and a new phrasing can get past it, which is why it is not relied on.

## Data model

`users`, `profiles`, `tokens` (SHA-256 only), `restaurants`, `dishes`, `carts`, `cart_items`, `confirmations`, `orders`, `order_items`, `order_events`, `chat_sessions`, `group_sessions`. Every cart, confirmation, order and chat row is keyed by user, and every query filters on the authenticated user. Passwords use scrypt with a per-user salt.

## Trade-offs

- **One process** keeps deployment free and simple. Scaling out would need the event bus, simulator and rate limiter moved out (for example Postgres `LISTEN/NOTIFY` and `FOR UPDATE SKIP LOCKED`).
- **Stateless MCP** (no sessions): any request can be served alone.
- **Deterministic planner:** keeps the app usable and testable with no key or during an outage; it understands far less than a model.
