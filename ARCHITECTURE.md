# Architecture

One Node 24 service exposes three logical components. The HTTP boundary between Genie and MCP is real. REST and MCP invoke the same TypeScript commerce functions, so they cannot diverge on checkout policy.

```mermaid
flowchart TD
  Web[Browser chat and cart] -->|POST /api/chat| Agent[Genie controller]
  Agent -->|Optional search planning| Model[Function-calling parser]
  Agent -->|Official SDK client and bearer| MCP[POST /mcp]
  External[Inspector or external assistant] -->|Streamable HTTP and bearer| MCP
  MCP --> Tools[Typed commerce operations]
  Web -->|Profile, cart and history| REST[REST API]
  REST --> Tools
  Tools --> Catalog[Projected JSON catalogue]
  Tools --> DB[(PostgreSQL or SQLite WAL)]
  Agent -->|Session context and past order| DB
  DB --> Sim[Order time and cancellation simulator]
  Sim --> Events[GET /api/events]
  Events -->|Authenticated SSE| Web
```

## Trust boundaries

- Authentication resolves a bearer token to a user before creating a request-scoped MCP server. The tool closures capture that ID. No tool accepts an account ID. Scrypt uses a random salt per password. Only a SHA-256 digest of each random 256-bit session token is stored. Session lifetime is seven days.
- The dataset is untrusted. On startup, Zod projects an explicit restaurant schema that omits descriptions. Eight injected descriptions never reach ranking, prompts, tool results or HTML. The dish and restaurant fields are displayed as escaped data. The optional model receives only a user utterance and a bounded search schema. It has no checkout tool.
- A menu is readable even if closed or distant. Ordering requires the current city, is_open, diet, allergen checks, a single restaurant and an affordable whole cart. The nonveg diet permits all three dish types, eggetarian permits egg and veg, veg permits veg, and Jain additionally requires jain_friendly. A hint cannot relax the profile. A failed edit rolls back the whole transaction, including a swap.
- The browser is a bearer client. It stores its token in localStorage. A restrictive script policy and escaping reduce script injection risk, but a successful same-origin script compromise could read it. For a production web client use an HttpOnly session proxy, separate scoped external credentials, stronger abuse controls, verified accounts and a retention policy. Public evaluation accounts are for synthetic data only.

## Data model

| Store | Key and ownership | Contents |
| --- | --- | --- |
| restaurants / dishes | R and D IDs | Read-only in-memory maps loaded from the supplied JSON. Each dish references one restaurant. |
| users | id | Optional unique email and password hash, JSON profile with address, optional coordinates, city, budget, allergens and diet |
| sessions | token digest, user FK | Expiration, current short-lived chat context, choices and pending preview handle |
| cart | user FK + dish ID | Quantity from 1 to 50. A zero edit deletes a row. |
| previews | user FK, unique ID digest | One active snapshot, expiry and confirmation stage |
| orders | order ID, indexed by user and creation time | Immutable item, price and address snapshot, creation time and cancellation status |

The chat context retains its active confirmation handle server-side so a later “yes” can use it. The preview table holds the digest. The handle never appears in Genie’s browser trace. External MCP clients receive the actual ID and are responsible for collecting the human’s approval.

## Checkout and concurrency

1. PostgreSQL mutations run on a single pooled connection. Each cart, preview, checkout, cancellation or profile change locks the owning user row with `SELECT ... FOR UPDATE` before reading state. Concurrent transactions for that user wait and then read the committed state under READ COMMITTED. Other users can proceed independently. Locally, a queue serializes access to one SQLite connection and writes use `BEGIN IMMEDIATE`. The service reconstructs the cart from authoritative dish IDs, validates each line and the total, then invalidates old approvals. A profile change also empties the cart.
2. A preview binds a cryptographically random value to the user, address, cart, prices and expiration. Its default lifetime is five minutes. A later preview supersedes it.
3. Genie only accepts an explicit, standalone affirmative when its session has a pending preview. A negative answer, new chat or unrelated turn drops chat approval. A random ID, another user’s ID or an expired preview fails at the commerce boundary.
4. At placement the backend recomputes the snapshot inside the write transaction. For totals above ₹2,000 it rotates the first ID, returns placed=false and requires the second preview to be approved separately. Otherwise it inserts one order, deletes the cart and consumes approval before commit. Two simultaneous requests cannot both place an order.

The ID proves that a client obtained a current preview. A general MCP server cannot establish that a third-party client really asked a person. Real payments would warrant a separate trusted confirmation UI.

## Search planning

The controller handles confirmation, refusal, cart controls and order lifecycle commands before search planning. The local parser recognizes explicit constraints and blocks unsupported restrictions. On a food request the optional provider sees the current utterance and a single plan_search function. No session data, address fields, catalogue descriptions, prior tool output or checkout handles are appended. Never send secrets in chat.

The model can propose a search term, filters, quantity, ranking and browse, select or clarify intent. A strict schema rejects unexpected fields or multiple calls. Server code preserves locally recognized items and quantities, takes stricter price and time ceilings, and unions allergen exclusions. Search suggestions are ranked within the returned matches. Failed calls fall back after at most eight seconds. A separate planner event reports the source without including model prose, keys or raw provider errors. Only MCP tools can change the cart or create orders.

## Ranking, ETA and lifecycle

Search intersects the profile and requested filters, ranks restaurants by rating then ETA, and dishes by rating then price. Search shows a restaurant’s fastest qualifying ETA and the ETA of each returned dish. An order uses the maximum line prep time plus travel, assuming parallel preparation. Travel minutes are the ceiling of great-circle distance in kilometres divided by 25 km/h, multiplied by 60. Coordinates come from the profile. Text addresses default to a fixed city centre, without geocoding. No taxes or delivery charges are added. The dataset’s is_open flag is authoritative for reproducible tests.

Status advances every STEP_SECONDS, default 20, through PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Every read derives progress from the creation timestamp. A sleeping service catches up after restart without a background polling job. Keep STEP_SECONDS stable across deployments. Cancellation is allowed in the first two stages, and CANCELLED is terminal. A private SSE connection compares snapshots every 1.5 seconds and sends only changes plus heartbeats.

## Trade-offs

A configured DATABASE_URL selects PostgreSQL with up to five pooled connections per process. Tables and indexes are created on startup. The catalogue stays in memory. Per-user transactions do not span network calls to the planner or the MCP client. This keeps lock times short. SQLite remains convenient for offline use. Switching stores requires a separate import to preserve old records. Replication would require shared chat turn coordination and rate limiting. SSE polls only for connected clients, so large deployments would benefit from a shared status event channel. The local parser makes the demo reproducible at zero model cost, with less language coverage than a hosted planner. The optional provider can only propose search arguments. Model output, local parsing and client advice remain subordinate to the same backend policy.
