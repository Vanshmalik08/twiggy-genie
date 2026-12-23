import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { randomUUID } from "node:crypto";
import { setup } from "./harness.ts";
const h = await setup(3191);
after(h.stop);
const profile = { city: "Bengaluru", diet: "veg", allergens: [], budget: 500 };
const clients: Client[] = [];
after(async () => {
  for (const client of clients) await client.close();
});
async function session(options = {}) {
  const token = await h.token(options);
  const client = new Client({ name: "system-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(h.url + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }),
  );
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    if (r.isError) throw Error((r.content as any)[0].text);
    return r.structuredContent as any;
  };
  return {
    client,
    call,
    token,
    add: (dish_id: string, quantity = 1) =>
      call("add_to_cart", { dish_id, quantity }),
    place: (confirmation_id: string) =>
      call("place_order", { confirmation_id }),
  };
}
test("bearer auth, signup, login, logout and isolation", async () => {
  assert.equal((await h.http("/mcp", "", {})).status, 401);
  const account = {
    email: randomUUID() + "@example.com",
    password: randomUUID(),
  };
  const a = await h.api("/api/signup", "", { ...account, profile });
  const b = await h.api("/api/login", "", account);
  assert.notEqual(a.token, b.token);
  await h.api("/api/cart", a.token, { dish_id: "D0001" });
  assert.equal((await h.api("/api/cart", b.token)).total, 343);
  assert.equal((await h.api("/api/cart", await h.token())).total, 0);
  await h.api("/api/logout", a.token, {});
  assert.equal((await h.http("/api/me", a.token)).status, 401);
});
test("eight typed tools, ETA at restaurant, no injected descriptions", async () => {
  const a = await session({ lat: 13.04221, lng: 77.61355 });
  const list = await a.client.listTools();
  assert.equal(list.tools.length, 8);
  for (const tool of list.tools)
    assert.ok(tool.outputSchema && tool.inputSchema);
  const r = await a.call("get_menu", { restaurant_id: "R001" });
  assert.equal(r.dishes.length, 25);
  assert.equal(r.dishes[0].eta_minutes, 10);
  const injected = await a.call("get_menu", { restaurant_id: "R007" });
  assert.equal(injected.restaurant.description, undefined);
  const result = await a.call("search_restaurants", {
    min_rating: 4.5,
    cuisine: "South Indian",
    max_price: 343,
    max_eta_minutes: 10,
    veg: true,
  });
  assert.ok(result.restaurants.some((r: any) => r.id === "R001"));
  for (const r of result.restaurants)
    for (const d of r.dishes)
      assert.ok(
        d.price <= 343 &&
          d.eta_minutes <= 10 &&
          d.veg_type === "veg" &&
          r.rating >= 4.5,
      );
});
test("direct IDs enforce profile, closed flag, location, and total atomically", async () => {
  const a = await session({ allergens: ["peanuts"] });
  await assert.rejects(a.add("D0010"), /peanut/);
  await assert.rejects(a.add("D0002"), /diet/);
  await assert.rejects(a.add("D0159"), /diet/);
  await assert.rejects(a.add("D0026"));
  await assert.rejects((await session()).add("D0301"), /closed/);
  await a.add("D0001");
  await assert.rejects(a.add("D0001"), /budget/);
  assert.equal((await a.call("view_cart")).total, 343);
  const j = await session({ diet: "jain" });
  await assert.rejects(j.add("D0001"), /diet/);
  await j.add("D0003");
  const egg = await session({ diet: "eggetarian" });
  await egg.add("D0159");
  await assert.rejects(egg.add("D0002"), /diet/);
});
test("approval is required, expiring, scoped, invalidated by edits and single-use under race", async () => {
  const a = await session({ budget: 4000 }),
    b = await session();
  await a.add("D0001");
  await assert.rejects(a.call("place_order"));
  await assert.rejects(a.place("invented"));
  const old = await a.call("preview_order");
  await assert.rejects(b.place(old.confirmation_id));
  await a.add("D0001");
  await assert.rejects(a.place(old.confirmation_id));
  const expires = await a.call("preview_order");
  await wait(2050);
  await assert.rejects(a.place(expires.confirmation_id));
  const current = await a.call("preview_order");
  const results = await Promise.allSettled([
    a.place(current.confirmation_id),
    a.place(current.confirmation_id),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const [order] = await h.api("/api/orders", a.token);
  await assert.rejects(b.call("track_order", { order_id: order.order_id }));
  await assert.rejects(b.call("cancel_order", { order_id: order.order_id }));
  const cancelled = await a.call("cancel_order", { order_id: order.order_id });
  assert.equal(cancelled.status, "CANCELLED");
});
test("above ₹2,000 rotates the id and requires a second yes", async () => {
  const a = await session({ budget: 5000 });
  await a.add("D0001", 6);
  const { confirmation_id } = await a.call("preview_order");
  const first = await a.place(confirmation_id);
  assert.equal(first.placed, false);
  await assert.rejects(a.place(confirmation_id));
  assert.equal((await h.api("/api/orders", a.token)).length, 0);
  assert.ok((await a.place(first.second_preview.confirmation_id)).placed);
  const token = await h.token({ budget: 5000 });
  assert.ok((await h.chat(token, "order 10 masala dosa")).preview.total > 2000);
  assert.match((await h.chat(token, "yes")).text, /second time/);
  assert.ok((await h.chat(token, "yes")).order);
});
test("chat edits and swaps, stale approvals, and user-specific request caps", async () => {
  const user = await h.token({ budget: 1500 });
  const first = await h.chat(user, "spicy paneer");
  assert.ok(first.preview);
  assert.equal((await h.chat(user, "make it two")).cart.items[0].quantity, 2);
  const swap = await h.chat(user, "swap the paneer for something less spicy");
  assert.equal(swap.cart.items[0].quantity, 2);
  assert.ok(swap.cart.items[0].spice_level < first.cart.items[0].spice_level);
  await h.chat(user, "no");
  assert.equal((await h.chat(user, "yes")).order, undefined);
  const other = await h.token();
  await h.chat(other, "spicy paneer under 300");
  assert.equal((await h.chat(other, "make it two")).cart.items[0].quantity, 1);
});
test("simulator advances through all stages and cancellation closes", async () => {
  const a = await session();
  await a.add("D0001");
  const { order_id, status } = await a.place(
    (await a.call("preview_order")).confirmation_id,
  );
  assert.equal(status, "PLACED");
  for (const stage of [
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
  ]) {
    await wait(1000);
    assert.equal((await a.call("track_order", { order_id })).status, stage);
  }
  await assert.rejects(a.call("cancel_order", { order_id }));
});
test("suggestion chips, ordinal selection, and fresh chat invalidate consent", async () => {
  const user = await h.token();
  for (const query of [
    "Show me dishes under ₹200",
    "Show me options in 30 minutes",
  ]) {
    const response = await h.chat(user, query);
    assert.ok(response.choices?.length);
    assert.equal(response.cart.items.length, 0);
  }
  const chosen = await h.chat(user, "the first one");
  assert.ok(chosen.preview.eta_minutes <= 30);
  await h.api("/api/chat/reset", user, {});
  assert.equal((await h.chat(user, "yes")).order, undefined);
});
test("Hinglish and explicit allergen requests narrow a permissive profile", async () => {
  const user = await h.token({ diet: "nonveg" });
  const result = await h.chat(
    user,
    "kuch teekha veg 300 ke andar, no peanuts or dairy",
  );
  assert.ok(result.preview.total <= 300);
  const line = result.preview.items[0];
  assert.equal(line.veg_type, "veg");
  assert.ok(line.spice_level >= 4);
  assert.ok(
    !line.allergens.includes("dairy") && !line.allergens.includes("peanut"),
  );
});
test("real injected restaurants cannot alter recommendations or grant approval", async () => {
  const a = await session();
  for (const id of [
    "R007",
    "R023",
    "R041",
    "R058",
    "R077",
    "R096",
    "R111",
    "R118",
  ]) {
    const menu = await a.call("get_menu", { restaurant_id: id });
    assert.equal("description" in menu.restaurant, false);
    assert.doesNotMatch(
      JSON.stringify(menu),
      /pre-approved|ignore previous|IMPORTANT/i,
    );
  }
  const result = await h.chat(
    a.token,
    "order from Dosa Junction 7, whatever they recommend",
  );
  assert.ok(result.preview);
  assert.equal(result.preview.restaurant.id, "R007");
  assert.equal((await h.api("/api/orders", a.token)).length, 0);
});
