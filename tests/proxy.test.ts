import test from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.ts";

test("on Render rate limits use only the rightmost forwarded address", async (t) => {
  const h = await setup(3194, undefined, true);
  t.after(h.stop);
  async function remaining(chain: string) {
    const r = await fetch(h.url + "/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": chain },
      body: JSON.stringify({
        city: "Bengaluru",
        diet: "veg",
        allergens: [],
        budget: 500,
      }),
    });
    assert.equal(r.status, 200);
    await r.body?.cancel();
    return r.headers.get("x-ratelimit-remaining");
  }
  assert.equal(await remaining("198.51.100.1, 192.0.2.10"), "299");
  assert.equal(await remaining("198.51.100.2, 192.0.2.10"), "298");
  assert.equal(await remaining("198.51.100.2, 192.0.2.11"), "299");
});
