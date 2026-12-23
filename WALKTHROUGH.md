# Five-minute walkthrough

## 1. Show one safe order

Open Preferences. Select vegetarian, Bengaluru, peanut allergy, ₹500. Ask “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian.” Expand the trace. Point to the dish’s spice level, price, time and restaurant. Check Orders before saying yes. Try “make it two” and explain why the original ₹300 limit still applies. Use Review order to obtain a new preview.

## 2. Explain the decision to act

Try “something nice” in an empty cart. The controller lacks a cuisine, dish or useful constraint, so it asks one question. “Show me options in 30 minutes” searches without an edit. Choosing a result changes the cart. “Make it two” without a target asks which dish. All of those paths go through the same authenticated MCP endpoint.

## 3. Demonstrate the confirmation boundary

With a ₹5,000 profile, request ten masala dosas. Say yes once and show that the cart remains. The backend replaced the original ID. A second approval creates the order. Show the status change or cancel immediately. For the replay case, open tests/system.test.ts and the concurrent placement test.

A useful explanation is that the LLM cannot own transaction state. A random, expiring server-side ID binds approval to a user and an exact snapshot. The database transaction handles edits, stale clients and double clicks.

## 4. Discuss a real evaluation miss

Run npm run eval. Intent 5 asks for ten paneer biryanis in Pune with a ₹400 budget. No qualifying cart exists. A warning alone cannot count as a second approval. The evaluation therefore records a miss. The implementation explains the cap, asks for an alternative, and preserves the separate high-value test with a feasible order. The remaining gap is that the sample can never demonstrate the requested checkout without changing its assumptions.

A browser regression also caught the quick-search buttons asking for clarification despite a time or price constraint. The parser now recognizes option requests and retains the choices for “the first one”. A regression test covers both chips and the fresh-chat approval reset.

## 5. Before submission

- Use the actual new public GitHub repository and preserve real development dates. The local commits were made in one session. A requirement for activity on five separate days needs five actual days of work.
- Run npm run check, npm test, and npm run eval. Inspect the five misses. Check that no .env, SQLite database, personal data or credentials are staged.
- Verify the deployed root in a signed-out browser and run Inspector against its public HTTPS endpoint. Keep the public repository URL and the deployed origin together for the reviewer.
- Describe voice and Hinglish as partial browser and vocabulary support. Be clear that order fulfilment is simulated.
