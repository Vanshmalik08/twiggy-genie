import { db, atomic, type Row } from "./storage.ts";
import type { Profile } from "./catalog.ts";
import { z } from "zod";
import {
  byId,
  blocked,
  dishById,
  dishSchema,
  filters,
  matchSchema,
  menus,
  restaurantSchema,
  search,
  travel,
} from "./catalog.ts";
import { insist, profile, random, digest, invalidate } from "./db.ts";

const line = dishSchema.extend({ quantity: z.number(), subtotal: z.number() });
const cartSchema = z.object({
  restaurant: restaurantSchema.nullable(),
  items: z.array(line),
  total: z.number(),
  currency: z.literal("INR"),
  eta_minutes: z.number(),
  budget: z.number(),
});
export type Cart = z.infer<typeof cartSchema>;
export async function readCart(uid: string) {
  const rows = await db.all(
    "SELECT u.profile, u.email, c.dish, c.qty FROM users u LEFT JOIN cart c ON u.id=c.uid WHERE u.id=? ORDER BY c.dish",
    uid,
  );
  insist(rows.length, "User not found.");
  const p: Profile = JSON.parse(String(rows[0].profile));
  const items = rows
    .filter((row) => row.dish != null)
    .map((row) => {
      const d = dishById.get(String(row.dish))!;
      const reason = blocked(d, p);
      insist(!reason, reason ?? "Unavailable");
      const quantity = Number(row.qty);
      return { ...d, quantity, subtotal: d.price * quantity };
    });
  const restaurant = items.length ? byId.get(items[0].restaurant_id)! : null;
  if (restaurant) {
    insist(
      restaurant.city === p.city &&
        items.every((i) => i.restaurant_id === restaurant.id),
      "Choose a single restaurant in your city.",
    );
    insist(restaurant.is_open, "Restaurant closed.");
  }
  const total = items.reduce((a, b) => a + b.subtotal, 0);
  insist(
    total <= p.budget,
    "That would cost ₹" +
      total +
      ", above your ₹" +
      p.budget +
      " budget. Change your budget in Preferences or choose fewer items.",
  );
  const cart: Cart = {
    restaurant,
    items,
    total,
    currency: "INR",
    eta_minutes: restaurant
      ? travel(restaurant, p).travel_minutes +
        Math.max(...items.map((i) => i.prep_minutes))
      : 0,
    budget: p.budget,
  };
  return { cart, profile: p, guest: !rows[0].email };
}
export async function cart(uid: string) {
  return (await readCart(uid)).cart;
}
const edit = z
  .object({
    dish_id: z.string(),
    quantity: z
      .int()
      .min(0)
      .max(50)
      .optional()
      .describe("Defaults to 1. Zero removes a dish."),
    mode: z.enum(["add", "set", "replace_cart"]).optional(),
    replace_dish_id: z.string().optional().describe("Swap a line atomically"),
  })
  .strict();
async function change(uid: string, input: z.infer<typeof edit>) {
  const { dish_id, quantity = 1, mode = "add", replace_dish_id } = input;
  insist(dishById.has(dish_id), "Unknown dish.");
  if (mode === "replace_cart")
    await db.run("DELETE FROM cart WHERE uid=?", uid);
  if (replace_dish_id)
    insist(
      await db.run(
        "DELETE FROM cart WHERE uid=? AND dish=?",
        uid,
        replace_dish_id,
      ),
      "Item no longer in cart.",
    );
  if (!quantity)
    await db.run("DELETE FROM cart WHERE uid=? AND dish=?", uid, dish_id);
  else {
    const existing = await db.get(
      "SELECT qty FROM cart WHERE uid=? AND dish=?",
      uid,
      dish_id,
    );
    const count = quantity + (mode === "add" ? Number(existing?.qty ?? 0) : 0);
    insist(count <= 50, "Maximum 50 per item.");
    await db.run(
      "INSERT INTO cart VALUES (?,?,?) ON CONFLICT(uid,dish) DO UPDATE SET qty=excluded.qty",
      uid,
      dish_id,
      count,
    );
  }
  const checked = await cart(uid);
  await invalidate(uid);
  return checked;
}
const stages = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
const orderSchema = cartSchema.extend({
  order_id: z.string(),
  status: z.enum(stages),
  created_at: z.number(),
  address: z.string(),
});
export type Order = z.infer<typeof orderSchema>;
const step = Math.max(1, Number(process.env.STEP_SECONDS) || 20) * 1000;
// Reconstruct progress from the order time so idle services need no polling job.
function simulate(row: Row): Order {
  const created_at = Number(row.created);
  const stage = Math.max(
    0,
    Math.min(4, Math.floor((Date.now() - created_at) / step)),
  );
  return {
    ...JSON.parse(String(row.summary)),
    order_id: row.id,
    created_at,
    status:
      row.status === "CANCELLED"
        ? "CANCELLED"
        : row.status === "DELIVERED"
          ? "DELIVERED"
          : stages[stage],
  };
}
export async function history(uid: string): Promise<Order[]> {
  return (
    await db.all(
      "SELECT * FROM orders WHERE uid=? ORDER BY created DESC LIMIT 20",
      uid,
    )
  ).map(simulate);
}
async function lookup(uid: string, id: string, cancel = false): Promise<Order> {
  const row = await db.get(
    "SELECT * FROM orders WHERE uid=? AND id=?",
    uid,
    id,
  );
  insist(row, "Order not found.");
  const order = simulate(row);
  if (cancel) {
    insist(
      ["PLACED", "ACCEPTED"].includes(order.status),
      "It is too late to cancel this order.",
    );
    await db.run(
      "UPDATE orders SET status='CANCELLED' WHERE id=? AND uid=?",
      id,
      uid,
    );
    order.status = "CANCELLED";
  }
  return order;
}
const previewSchema = cartSchema.extend({
  confirmation_id: z.string(),
  expires_at: z.number(),
  address: z.string(),
  requires_second_confirmation: z.boolean(),
  message: z.string(),
});
export type Preview = z.infer<typeof previewSchema>;
async function summary(uid: string) {
  const { cart: c, profile: p } = await readCart(uid);
  insist(c.items.length, "Your cart is empty.");

  return { ...c, address: p.address + ", " + p.city };
}
async function preview(uid: string, stage = 1): Promise<Preview> {
  const c = await summary(uid);
  const confirmation_id = random(),
    expires_at =
      Date.now() +
      1000 * Math.max(1, Number(process.env.CONFIRM_SECONDS) || 300);
  await db.run(
    `INSERT INTO previews VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET
    hash=excluded.hash,expires=excluded.expires,snapshot=excluded.snapshot,stage=excluded.stage`,
    uid,
    digest(confirmation_id),
    expires_at,
    JSON.stringify(c),
    stage,
  );
  const requires_second_confirmation = c.total > 2000;
  return {
    ...c,
    confirmation_id,
    expires_at,
    requires_second_confirmation,
    message:
      stage === 2
        ? "Over ₹2,000. Ask again for explicit approval of ₹" + c.total + "."
        : "Show this preview and ask for explicit approval before placing.",
  };
}
async function place(uid: string, id: string) {
  const record = await db.get(
    "SELECT * FROM previews WHERE uid=? AND hash=?",
    uid,
    digest(id),
  );
  insist(
    record && Number(record.expires) > Date.now(),
    "Missing, expired or invalid approval. Preview the cart again.",
  );
  const c = await summary(uid);
  insist(JSON.stringify(c) === record.snapshot, "Cart changed. Preview again.");
  if (c.total > 2000 && record.stage === 1)
    return { placed: false as const, second_preview: await preview(uid, 2) };
  const orderId = "TG-" + random().slice(0, 12);
  await db.run(
    "INSERT INTO orders VALUES(?,?,?,?,?)",
    orderId,
    uid,
    JSON.stringify(c),
    Date.now(),
    "PLACED",
  );
  await db.run("DELETE FROM cart WHERE uid=?", uid);
  await invalidate(uid);
  return { placed: true as const, ...(await lookup(uid, orderId)) };
}
function tool<I extends z.ZodObject, O extends z.ZodObject>(
  description: string,
  input: I,
  output: O,
  run: (uid: string, args: z.output<I>) => Promise<z.input<O>>,
  mode: "read" | "write",
) {
  return {
    description,
    input,
    output,
    execute: async (uid: string, args: unknown) => {
      const parsed = input.parse(args);
      const invoke = async () => output.parse(await run(uid, parsed));
      return mode === "write" ? atomic(uid, invoke) : invoke();
    },
  };
}
const orderId = z.object({ order_id: z.string() }).strict();
export const tools = {
  search_restaurants: tool(
    "Open restaurants and eligible dishes in your city. Filters only narrow your profile. ETA in minutes, prices in INR.",
    filters,
    z.object({ restaurants: z.array(matchSchema) }),
    async (uid, args) => search(await profile(uid), args),
    "read",
  ),
  get_menu: tool(
    "Read a menu, including unavailable dishes and reasons. Only add eligible items.",
    z.object({ restaurant_id: z.string() }).strict(),
    z.object({
      restaurant: restaurantSchema,
      dishes: z.array(
        dishSchema.extend({
          eta_minutes: z.number(),
          available: z.boolean(),
          reason: z.string().optional(),
        }),
      ),
    }),
    async (uid, { restaurant_id }) => {
      const r = byId.get(restaurant_id),
        p = await profile(uid);
      insist(r, "Restaurant not found.");
      return {
        restaurant: r,
        dishes: menus.get(r.id)!.map((d) => {
          const reason = !r.is_open
            ? "Closed"
            : r.city !== p.city
              ? "Outside your city"
              : (blocked(d, p) ?? (d.price > p.budget ? "Above budget" : null));
          return {
            ...d,
            eta_minutes: travel(r, p).travel_minutes + d.prep_minutes,
            available: !reason,
            ...(reason ? { reason } : {}),
          };
        }),
      };
    },
    "read",
  ),
  add_to_cart: tool(
    "Add to one restaurant cart. Use mode set for absolute quantities, or quantity 0 to remove. Changes void approval.",
    edit,
    cartSchema,
    change,
    "write",
  ),
  view_cart: tool(
    "Read your current cart.",
    z.object({}).strict(),
    cartSchema,
    cart,
    "read",
  ),
  preview_order: tool(
    "Preview the exact cart and get a short-lived confirmation_id. Ask the user to approve the total and address.",
    z.object({}).strict(),
    previewSchema,
    (uid) => preview(uid),
    "write",
  ),
  place_order: tool(
    "Only after explicit yes. If placed=false, show second_preview and ask AGAIN, then use its new confirmation_id.",
    z.object({ confirmation_id: z.string().min(1) }).strict(),
    orderSchema.partial().extend({
      placed: z.boolean(),
      second_preview: previewSchema.optional(),
    }),
    (uid, args) => place(uid, args.confirmation_id),
    "write",
  ),
  track_order: tool(
    "Look up one of your orders.",
    orderId,
    orderSchema,
    (uid, a) => lookup(uid, a.order_id),
    "read",
  ),
  cancel_order: tool(
    "Cancel your order before preparation starts.",
    orderId,
    orderSchema,
    (uid, a) => lookup(uid, a.order_id, true),
    "write",
  ),
};
export type Tool = keyof typeof tools;
