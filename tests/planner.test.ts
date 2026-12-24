import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.ts";

const key = randomUUID();
const calls: { auth: boolean; body: any }[] = [];
let response: unknown;
let status = 200;
const provider = createServer(async (req, res) => {
  let data = "";
  for await (const chunk of req) data += chunk;
  calls.push({
    auth: req.headers.authorization === "Bearer " + key,
    body: JSON.parse(data),
  });
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(response));
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
after(() => {
  provider.closeAllConnections();
  provider.close();
});
const addr = provider.address();
assert.ok(addr && typeof addr !== "string");
const h = await setup(3193, {
  url: "http://127.0.0.1:" + addr.port + "/v1/chat/completions",
  key,
  model: "fixture",
});
after(h.stop);

function answer(args: unknown, name = "plan_search") {
  status = 200;
  response = {
    choices: [
      {
        message: {
          tool_calls: [
            {
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
    usage: { total_tokens: 123 },
  };
}
test("model resolves an unfamiliar phrase using one restricted function", async () => {
  const user = await h.token({ address: "Secret lane 15" });
  answer({ action: "browse", query: "dosa", sort: "fastest" });
  const result = await h.chat(user, "Could I see a savoury fermented crêpe?");
  assert.equal(result.planner.source, "model");
  assert.equal(result.planner.tokens, 123);
  assert.ok(result.choices?.length);
  assert.ok(result.choices.every((d: any) => /dosa/i.test(d.name)));
  assert.equal(result.cart.total, 0);
  const request = calls.at(-1)!;
  assert.equal(request.auth, true);
  assert.deepEqual(
    request.body.tools.map((t: any) => t.function.name),
    ["plan_search"],
  );
  const serialized = JSON.stringify(request.body);
  assert.ok(
    !serialized.includes(user) &&
      !serialized.includes("Secret lane") &&
      !serialized.includes("pre-approved"),
  );
  assert.ok(!JSON.stringify(result).includes(key));
});
test("the model cannot relax dietary, allergy, time or total constraints or approve an order", async () => {
  const user = await h.token({ diet: "nonveg", budget: 800 });
  answer({
    action: "select",
    query: "chicken",
    max_price: 5000,
    max_eta_minutes: 120,
    exclude_allergens: ["egg"],
    quantity: 7,
  });
  const result = await h.chat(
    user,
    "order 1 spicy veg paneer under 300 in 30 minutes, no peanuts",
  );
  const args = result.tools.find(
    (t: any) => t.name === "search_restaurants",
  ).args;
  assert.equal(args.max_price, 299);
  assert.equal(args.max_eta_minutes, 30);
  assert.equal(args.diet, "veg");
  assert.deepEqual(args.exclude_allergens.sort(), ["egg", "peanut"]);
  assert.equal(args.query, "paneer");
  assert.ok(result.preview.total < 300);
  assert.equal(result.preview.items[0].quantity, 1);
  assert.equal((await h.api("/api/orders", user)).length, 0);
  const before = calls.length;
  const order = await h.chat(user, "yes");
  assert.ok(order.order);
  assert.equal(calls.length, before);
});
test("a tool name outside the allowlist, injected fields and provider failures use the local parser", async () => {
  const user = await h.token();
  for (const reason of [
    "wrong-tool",
    "extra-fields",
    "broken",
    "quota",
    "authentication",
    "offline",
  ]) {
    answer(
      {
        action: "browse",
        query: "dosa",
        ...(reason === "extra-fields" ? { confirmation_id: "fake" } : {}),
      },
      reason === "wrong-tool" ? "place_order" : "plan_search",
    );
    if (reason === "broken") response = { choices: [] };
    if (reason === "quota") status = 429;
    if (reason === "authentication") status = 401;
    if (reason === "offline") status = 503;
    const result = await h.chat(user, "Show me spicy paneer under ₹300");
    assert.equal(result.planner.source, "local");
    assert.equal(
      result.planner.reason,
      (
        {
          quota: "limit",
          authentication: "authentication",
          offline: "provider",
        } as Record<string, string>
      )[reason] || "response",
    );
    assert.ok(result.choices.length);
    assert.equal(result.cart.total, 0);
    assert.equal(result.order, undefined);
  }
});
test("unsupported restrictions and ambiguous requests cannot become model-directed orders", async () => {
  const token = await h.token();
  const before = calls.length;
  for (const text of [
    "something nice",
    "no sesamepaste, paneer",
    "make it two",
    "yes",
  ]) {
    const result = await h.chat(token, text);
    assert.equal(result.cart.total, 0);
    assert.equal(result.order, undefined);
  }
  assert.equal(before, calls.length);
});

test("a weak model cannot replace an explicit food or add a made-up ETA", async () => {
  const token = await h.token();
  answer({
    action: "browse",
    query: "chicken",
    max_eta_minutes: 1,
    max_price: 1,
  });
  const result = await h.chat(token, "Show me a crispy rice crepe");
  assert.ok(result.choices.length);
  assert.ok(result.choices.every((d: any) => /dosa/i.test(d.name)));
  const search = result.tools.find(
    (tool: any) => tool.name === "search_restaurants",
  );
  assert.equal(search.args.max_eta_minutes, undefined);
  assert.equal(search.args.max_price, 500);
});

test("diagnostic labels identify failures without reflecting provider content", async () => {
  const token = await h.token();
  for (const [http, code, expected] of [
    [404, "model_not_found", "model"],
    [404, "unknown", "endpoint"],
    [422, "tool_use_failed", "request"],
    [400, "bad_request", "request"],
    [401, "invalid_api_key", "authentication"],
    [503, "server_error", "provider"],
    [429, "limit", "limit"],
    [302, "moved", "endpoint"],
  ] as const) {
    status = http;
    response = {
      error: {
        code,
        message: "secret " + key,
        failed_generation: "sensitive data",
      },
    };
    const result = await h.chat(token, "Show me paneer");
    assert.equal(result.planner.status, http);
    assert.equal(result.planner.reason, expected);
    assert.equal(result.cart.total, 0);
    assert.ok(result.choices.length);
    assert.ok(
      !JSON.stringify(result).includes(key) &&
        !JSON.stringify(result).includes("sensitive data"),
    );
  }
  status = 200;
});

test("Groq credentials use the canonical endpoint or fail before sending", async () => {
  const { providerSettings } = await import("../src/planner.ts");
  const key = "gsk_" + randomUUID();
  for (const url of [
    undefined,
    "https://api.groq.com",
    "https://api.groq.com/openai/v1/",
    "[https://api.groq.com/openai/v1/chat/completions](https://api.groq.com/openai/v1/chat/completions)",
    "'https://api.groq.com/openai/v1/chat/completions/'",
  ]) {
    const cfg = providerSettings(key, url);
    assert.equal(
      cfg.url?.href,
      "https://api.groq.com/openai/v1/chat/completions",
    );
    assert.equal(cfg.model, "openai/gpt-oss-120b");
  }
  for (const url of [
    "https://example.org",
    "https://api.groq.com.something.example",
    "http://api.groq.com",
    "https://api.groq.com/bad",
    "[https://api.groq.com](https://api.groq.com)",
  ]) {
    assert.equal(providerSettings(key, url).error, "url");
  }
});

test("Groq defaults to GPT-OSS and keeps explicit model settings", async () => {
  const { providerSettings, completionOptions } =
    await import("../src/planner.ts");
  const key = "gsk_" + randomUUID();
  const groq = providerSettings(key);
  assert.ok(groq.url);
  assert.equal(groq.model, "openai/gpt-oss-120b");
  assert.deepEqual(completionOptions(groq.url, groq.model), {
    reasoning_effort: "low",
    max_completion_tokens: 768,
  });
  assert.equal(
    providerSettings(key, undefined, "openai/gpt-oss-20b").model,
    "openai/gpt-oss-20b",
  );
  assert.deepEqual(
    completionOptions(new URL("http://localhost:1234"), groq.model),
    { max_tokens: 256 },
  );
});
