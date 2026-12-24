// One non-ordering request. The provider credential stays on the target server.
import assert from "node:assert/strict";
const base = new URL(process.argv[2] || "http://localhost:3000");
if (
  base.protocol !== "https:" &&
  !["127.0.0.1", "localhost"].includes(base.hostname)
)
  throw Error("Use HTTPS outside localhost.");
async function post(path: string, body: unknown, token?: string) {
  const r = await fetch(new URL(path, base), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(90000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error(path + " failed with HTTP " + r.status);
  return r;
}
const { token } = await (
  await post("/api/eval/token", {
    city: "Bengaluru",
    diet: "veg",
    allergens: ["peanut"],
    budget: 500,
  })
).json();
assert.ok(token);
try {
  const response = await post(
    "/api/chat",
    { text: "Show me masala dosa under ₹400" },
    token,
  );
  const events = (await response.text())
    .trim()
    .split(/\r?\n\r?\n/)
    .map((frame) => {
      const [event, data] = frame.split(/\r?\n/);
      return { type: event.slice(7), data: JSON.parse(data.slice(6)) };
    });
  const planner = events.find((e) => e.type === "planner")?.data;
  if (!planner)
    throw Error("Planner trace missing. Check the deployed Git commit.");
  if (planner.source !== "model") {
    const help: Record<string, string> = {
      unconfigured: "Set LLM_API_KEY in Render.",
      configuration:
        "Check the URL, model name and key format in Render. Use plain text without Markdown.",
      endpoint:
        "Check LLM_URL. For Groq use https://api.groq.com/openai/v1/chat/completions",
      model:
        "Check the exact LLM_MODEL identifier and access in the provider console.",
      limit: "Check request limits and provider quota before retrying.",
      timeout:
        "The provider did not finish within 8 seconds. Check service status.",
      authentication:
        "Check API key and model permissions in the provider console.",
      request: "Check whether this model accepts required tool calls.",
      response: "The provider returned a malformed or unexpected tool call.",
      provider: "Check the provider status and retry later.",
      network:
        "Check the endpoint and outbound network from the deployed server.",
      unavailable:
        "The deployment returned a generic failure. Check for the diagnostic update.",
    };
    const label = [
      planner.reason,
      planner.status ? "HTTP " + planner.status : "",
      planner.detail,
    ]
      .filter(Boolean)
      .join(" · ");
    throw Error(
      "Model fallback (" +
        label +
        "). " +
        (help[planner.reason] ?? "Check provider settings."),
    );
  }
  const choices = events.find((e) => e.type === "choices")?.data;
  assert.ok(choices?.length, "Expected matching options");
  for (const d of choices)
    assert.ok(
      d.name.includes("Dosa") &&
        d.veg_type === "veg" &&
        d.price < 400 &&
        !d.allergens.includes("peanut"),
    );
  assert.ok(
    events.some(
      (e) =>
        e.type === "tool" && e.data.name === "search_restaurants" && e.data.ok,
    ),
  );
  assert.ok(
    !events.some(
      (e) =>
        e.type === "tool" &&
        ["add_to_cart", "place_order"].includes(e.data.name),
    ),
  );
  assert.equal(events.find((e) => e.type === "done")?.data.total, 0);
  console.log(
    "Verified model planning and MCP search",
    planner,
    "matches",
    choices.length,
  );
} finally {
  await post("/api/logout", {}, token);
}
