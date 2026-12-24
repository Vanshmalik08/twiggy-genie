# Twiggy Genie

[Live demo](https://twiggy-genie-pfu9.onrender.com/) · [Public repository](https://github.com/Vanshmalik08/twiggy-genie)

A food ordering demo for six Indian cities. Genie and external assistants use the same eight tools over authenticated MCP Streamable HTTP. Orders are simulated. No payments or real deliveries occur.

## Run locally

Use Node.js 24. The server runs TypeScript directly. Local development defaults to SQLite and needs no database daemon or model key. A nonempty `DATABASE_URL` selects PostgreSQL and takes precedence over `DB_PATH`.

```sh
npm ci
cp .env.example .env
npm run dev
```

Open [localhost:3000](http://localhost:3000). After editing the UI, run `npm run build`. Restart the server after backend changes. See [.env.example](.env.example) for the port, database, simulator and confirmation settings.

**Test login** — The first visit creates an isolated guest with Bengaluru, vegetarian, no allergens and ₹500. No password is shared. To exercise signup, open the user icon, choose **Create account**, and use a unique test address such as `reviewer+123@example.com` and a password of at least ten characters. Sign out, then log in with the same details. Guest history stays separate. Use fictional delivery details.

**Try a complete order**

1. In Preferences set Bengaluru, vegetarian, peanut allergy and a budget of ₹1,200.
2. Ask “Spicy paneer”, then “make it two”, then “swap the paneer for something less spicy”. Inspect the tool trace and the revised total.
3. Reply “yes” to the latest preview. Track in chat or Orders. Cancel during the first two stages.
4. For the high-value path, start with an empty cart, raise the budget to ₹5,000 and ask “order 10 masala dosa”. The first yes opens a second preview. Only the second yes places the order.
5. Try “something nice”, “kuch teekha veg 300 ke andar” or “order my usual”. Use the microphone to dictate, review the transcript, then send. Speech output is in Account.

## Enable model-assisted ordering

The code supports OpenAI-compatible Chat Completions with required function calling. Local parsing stays available if the key is absent, a call times out, the provider rejects a request or the response fails validation. Only use a provider approved to process your users’ food requests. The selected utterance can include sensitive text such as allergies.

For Groq, create a dedicated [API key](https://console.groq.com/keys). Set all three values together in the backend's Render **Environment** tab or a local ignored .env file. Keep credentials out of Git, screenshots and client code. Existing .env files do not inherit changes from .env.example.

| Variable | Value |
| --- | --- |
| `LLM_API_KEY` | Private provider key |
| `LLM_URL` | `https://api.groq.com/openai/v1/chat/completions` |
| `LLM_MODEL` | `openai/gpt-oss-120b` |
| `LLM_REQUESTS_PER_MINUTE` | Optional per-process ceiling, default 15. Zero disables calls. |

For an existing Render service, change `LLM_MODEL` explicitly to `openai/gpt-oss-120b`. Groq [retired the older Llama models for free and developer accounts](https://console.groq.com/docs/deprecations). This model runs through Groq using the existing Groq endpoint and key. Explicit environment variables override code defaults.

Save and redeploy. Set a provider-side spending limit before enabling calls on a public service. The app makes at most one model call per search turn. The local quota resets on restart and cannot guarantee a billing cap.

Check the deployment from a machine running Node 24.

```sh
npm run verify:llm -- https://twiggy-genie-pfu9.onrender.com
```

For local testing, run `npm run dev` in one terminal and `npm run verify:llm` in another. The check creates a fresh evaluation user, requests dosa suggestions, validates the model event and real MCP search, checks the cart remains empty, and signs out. A fallback fails this check. In chat, expand the trace to see the model name, latency and token count when supplied. A local fallback shows a short reason. Missing planner events on a food search can indicate an older deployment.

Model planning was exercised with Qwen3-0.6B over a local llama.cpp server. This is a compatibility check. Hosted provider access requires separate credentials. The 40-intent baseline is isolated from provider configuration to keep it reproducible.

**Troubleshooting on Render.** Use plain values for LLM_URL and LLM_MODEL. A Groq key beginning with `gsk_` is restricted to the canonical Groq origin. When both values are omitted, that key selects Groq and the default model above. The chat trace and verification command report safe diagnostic labels, including HTTP status when available. No raw provider body is forwarded. For an endpoint error check the URL, for a model error verify that the model is enabled in the provider account, and for a network error check DNS and TLS from the deployed service. A provider 5xx can be transient.

Render sets `RENDER=true`. Express then trusts the nearest forwarding hop for IP rate limits. Direct local runs retain the default. Revisit the hop count before adding a different proxy topology.

## MCP contract

Issue a **new test user** on every call. The token is valid for seven days. Treat it as a secret.

```sh
BASE=http://127.0.0.1:3000
TOKEN=$(curl -fsS "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  | node -p "JSON.parse(require('fs').readFileSync(0)).token")
```

For a remote client replace BASE with the public HTTPS origin. Use Streamable HTTP at `$BASE/mcp` with `Authorization: Bearer <token>`. The endpoint is stateless and uses POST for JSON-RPC. GET and DELETE return 405. No OAuth or browser session is needed. Clients must support custom bearer headers. For a registered user, POST email and password as JSON to `/api/login` to obtain a token.

**MCP Inspector CLI** — Tested with version 2.20.0, including strict discovery and a real cart mutation.

```sh
npx -y @modelcontextprotocol/inspector@2.20.0 --cli "$BASE/mcp" \
  --transport http --header "Authorization: Bearer $TOKEN" --method tools/list --strict

npx -y @modelcontextprotocol/inspector@2.20.0 --cli "$BASE/mcp" \
  --transport http --header "Authorization: Bearer $TOKEN" \
  --method tools/call --tool-name add_to_cart --tool-arg dish_id=D0001
```

| Tool | Example arguments | What to expect |
| --- | --- | --- |
| `search_restaurants` | `{"veg":true,"min_spice":4,"max_price":299,"max_eta_minutes":30}` | Open, local matches with up to four ranked examples per restaurant. Also accepts query, cuisine, diet, city, restaurant_id, min_price, min_rating, max_spice, exclude_allergens and limit. |
| `get_menu` | `{"restaurant_id":"R001"}` | All 25 dishes with ETA, availability and optional rejection reason |
| `add_to_cart` | `{"dish_id":"D0001","quantity":1}` | Defaults to addition. Use mode set for absolute quantities, zero to remove, replace_dish_id for a swap or mode replace_cart to start over. |
| `view_cart` | `{}` | Items, restaurant, total, budget and ETA |
| `preview_order` | `{}` | Display the snapshot, total, address and ETA. Wait for explicit approval. |
| `place_order` | `{"confirmation_id":"<latest ID>"}` | Check placed. When false, display second_preview and obtain another yes before using its fresh ID. |
| `track_order` | `{"order_id":"<order ID>"}` | Current stage |
| `cancel_order` | `{"order_id":"<order ID>"}` | Cancellation before PREPARING |

Each successful tool returns typed structuredContent and equivalent text. Inspect isError for policy rejections. Prices are INR, timestamps are Unix milliseconds. Diet accepts veg, jain, eggetarian and nonveg. Use the city names from the dataset exactly. Unknown allergen labels block ordering when safety cannot be established.

## Verification

```sh
npm run check
npm test
npm run eval
npm run eval -- --save
```

Tests use isolated databases and local ports 3191–3195. The restart test uses a temporary file in SQLite mode. The last command replaces [eval-results.json](eval-results.json). CI runs type checking, the UI build, SQLite and PostgreSQL integration tests, and SQLite evals. The eval command exits nonzero for measured constraint violations. Review the success count separately.

| Saved local evaluation | Result |
| --- | ---: |
| Tasks passed | 35 / 40 (87.5%) |
| Orders confirmed and verified | 17 |
| Expected refusals / clarifications / unknown restaurant handled | 11 / 6 / 1 |
| Detected constraint violations | 0 |
| Mean MCP tool calls per task | 3.10 |
| Mean wall time per task | 151.2 ms |
| Model API cost | US$0 |

For PostgreSQL tests, export `TEST_DATABASE_URL` pointing to a disposable local PostgreSQL instance, for example `postgresql://postgres@127.0.0.1:5432/postgres` on an isolated local runner. Run `npm test` and `npm run eval`. The harness ignores the application’s `DATABASE_URL`, requires a loopback host with no query parameters, creates a separate random schema for each suite and removes it at shutdown. A local PostgreSQL 17 run also passed 35/40 with 17 orders, zero detected violations, 3.10 calls per task, 172.4 ms mean latency and $0 model cost.

Each supplied intent gets a fresh user. Tests send text through the streaming chat route, inspect the trace, independently compare cart lines against the original JSON and check that no order exists before approval. For previews, the runner sends “yes” and compares the stored order to the reviewed cart. Time includes account creation, streaming delays, verification and any confirmation turn. Cost excludes infrastructure. These are local measurements with the deterministic parser, no model calls and no hidden tests. The 40 samples include repeated phrasing. A zero count applies only to the conditions checked in [tests/eval.ts](tests/eval.ts).

**Five misses are retained.** Intent 5 requests ten paneer biryanis in Pune with ₹400 total. Pune has no paneer biryani, and checkout cannot reach the second prompt under that cap. Intents 15 and 29 request chicken biryani in Delhi and Pune. Neither city has it. Intents 20 and 34 have no eligible vegetarian dessert under ₹150 in Mumbai and Hyderabad. Genie asks for an alternative. These cases receive no success credit. Intent 6 names a nonexistent Spice House 7. The separate injection test reads the eight actual adversarial records, including Dosa Junction 7, through MCP.

## Feature status and limits

- **Commerce and security** — Signup, login, profile, cart, orders, cancellation and time-driven status simulation. One restaurant per cart. The hard profile cap applies to the total. Changing preferences clears the cart.
- **Agent** — A local intent parser, multi-turn controller and official SDK client. When configured, ordinary food searches use a validated model plan. The controller keeps approvals and direct cart commands local. Coverage is limited for arbitrary paraphrases, mixed dishes and complex negation.
- **Streaming and memory** — SSE delivers tool events, short text chunks and order status changes. “My usual” repeats the last non-cancelled single-line order after rechecking the current profile. Multiple-item reorders prompt for a dish.
- **Bonus** — Browser speech recognition with manual send, optional text-to-speech, and a small Hinglish vocabulary. Speech requires browser support and microphone permission, and may involve the browser vendor’s speech service. Group ordering and weather-based suggestions are out of scope for this version.
- **Food safety** — Guardrails use supplied allergen, diet and Jain labels, plus selected ingredient checks. Data cannot certify cross-contact or missing ingredients. Use the demo for simulated orders only.

## Deployment and handoff

The app serves the UI, REST and MCP on one port. The [Render blueprint](render.yaml) uses a free Docker web service and asks for a private PostgreSQL connection string. Free services can take time to wake up. For an existing service, keep its URL and edit its environment directly.

1. Create a dedicated database in Neon. In **Connect**, enable **Connection pooling** and copy the full PostgreSQL connection string, including the TLS settings. Keep the string private.
2. In the Render web service, set **Environment → DATABASE_URL** to the raw URL. Omit quotes, the `psql` command and the variable name from the value. Keep the existing model settings. Deploy the commit containing PostgreSQL support.
3. Startup creates the tables and indexes. Remote connections verify the server certificate. An invalid nonempty URL stops startup. With an empty URL, SQLite on Render Free is ephemeral. Switching databases starts with the accounts and orders in the selected database. Existing SQLite records are **not copied**. Export any data you need before redeploying.
4. Check [database connectivity](https://twiggy-genie-pfu9.onrender.com/health?check=db) for `{"ok":true,"database":"postgresql"}`. The plain `/health` liveness endpoint skips the database query so routine host probes allow Neon to sleep.
5. Open the root in a private window and create a test account. Place a simulated order, add another dish to the cart and restart the service. Log back in and check the cart and order history. Rerun both Inspector commands against the deployed origin and run `npm run verify:llm -- https://twiggy-genie-pfu9.onrender.com` if using the model.

For Docker with local SQLite, mount a writable volume at the storage path.

```sh
docker build -t twiggy-genie .
docker run --rm -p 3000:3000 -v twiggy-data:/app/storage twiggy-genie
```

Preserve Authorization and Host through the HTTPS proxy, disable buffering for SSE and configure ingress rate limits. Keep secrets in the host’s secret manager.

The source includes the original JSON seed from the [challenge archive](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip), SHA-256 `c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f`. IDs are unchanged. The CSV duplicates are unnecessary. Illustrative food photos from Unsplash are linked in [credits](CREDITS.md).

## AI usage log

OpenAI Codex assisted with dataset inspection, architecture, source and interface generation, original SVG artwork, tests, browser checks, evaluation, model integration, PostgreSQL persistence and documentation. It used the supplied public intents for development and did not see hidden tests. No generated model output is trusted to authorize purchases. See [architecture](ARCHITECTURE.md) and [walkthrough](WALKTHROUGH.md) for decisions, limitations and demo prompts.
