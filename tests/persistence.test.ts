import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setup, testStore } from "./harness.ts";

test("profile, session, pending cart and order history survive a server restart", async (t) => {
  const store = await testStore(true);
  t.after(store.close);
  const first = await setup(3195, undefined, false, store);
  const credentials = {
    email: randomUUID() + "@example.com",
    password: randomUUID(),
  };
  const profile = {
    city: "Bengaluru",
    diet: "veg",
    allergens: [],
    budget: 1500,
    address: "Test address",
  };
  let token: string, orderId: string, confirmation_id: string;
  try {
    assert.deepEqual(await first.api("/health?check=db"), {
      ok: true,
      database: process.env.TEST_DATABASE_URL ? "postgresql" : "sqlite",
    });
    token = (await first.api("/api/signup", "", { ...credentials, profile }))
      .token;
    const add = () => first.api("/api/cart", token, { dish_id: "D0001" });
    await add();
    const preview = await first.api("/api/orders/preview", token, {});
    confirmation_id = preview.confirmation_id;
    orderId = (await first.api("/api/orders", token, { confirmation_id }))
      .order_id;
    await Promise.all([add(), add(), add()]);
  } finally {
    await first.stop();
  }

  const second = await setup(3195, undefined, false, store);
  try {
    const me = await second.api("/api/me", token);
    assert.equal(me.profile.address, profile.address);
    assert.equal(me.cart.items[0].quantity, 3);
    assert.equal(me.orders.length, 1);
    assert.equal(me.orders[0].order_id, orderId);
    assert.equal(
      (await second.http("/api/orders", token, { confirmation_id })).status,
      409,
    );
    const login = await second.api("/api/login", "", credentials);
    assert.deepEqual(await second.api("/api/cart", login.token), me.cart);
  } finally {
    await second.stop();
  }
});
