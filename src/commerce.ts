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
import {
  db,
  atomic,
  insist,
  profile,
  random,
  digest,
  invalidate,
} from "./db.ts";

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
export function cart(uid: string): Cart {
  const p = profile(uid);
  const items = db
    .prepare("SELECT * FROM cart WHERE uid=? ORDER BY rowid")
    .all(uid)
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
  return {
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
function change(uid: string, input: z.infer<typeof edit>) {
  const { dish_id, quantity = 1, mode = "add", replace_dish_id } = input;
  insist(dishById.has(dish_id), "Unknown dish.");
  if (mode === "replace_cart")
    db.prepare("DELETE FROM cart WHERE uid=?").run(uid);
  if (replace_dish_id)
    insist(
      db
        .prepare("DELETE FROM cart WHERE uid=? AND dish=?")
        .run(uid, replace_dish_id).changes,
      "Item no longer in cart.",
    );
  if (!quantity)
    db.prepare("DELETE FROM cart WHERE uid=? AND dish=?").run(uid, dish_id);
  else {
    const existing = db
      .prepare("SELECT qty FROM cart WHERE uid=? AND dish=?")
      .get(uid, dish_id);
    const count = quantity + (mode === "add" ? Number(existing?.qty ?? 0) : 0);
    insist(count <= 50, "Maximum 50 per item.");
    db.prepare("INSERT OR REPLACE INTO cart VALUES (?,?,?)").run(
      uid,
      dish_id,
      count,
    );
  }
  const checked = cart(uid);
  invalidate(uid);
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
export function simulate(now = Date.now()) {
  const rows = db
    .prepare(
      "SELECT id,created,status FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')",
    )
    .all();
  for (const row of rows) {
    const status =
      stages[
        Math.max(0, Math.min(4, Math.floor((now - Number(row.created)) / step)))
      ];
    if (status !== row.status)
      db.prepare("UPDATE orders SET status=? WHERE id=? AND status=?").run(
        status,
        row.id,
        row.status,
      );
  }
}
export function history(uid: string): Order[] {
  simulate();
  return db
    .prepare("SELECT * FROM orders WHERE uid=? ORDER BY created DESC LIMIT 20")
    .all(uid)
    .map((row) => ({
      ...JSON.parse(String(row.summary)),
      order_id: row.id,
      status: row.status,
      created_at: row.created,
    }));
}
function lookup(uid: string, id: string, cancel = false): Order {
  simulate();
  const row = db
    .prepare("SELECT * FROM orders WHERE uid=? AND id=?")
    .get(uid, id);
  insist(row, "Order not found.");
  if (cancel) {
    insist(
      ["PLACED", "ACCEPTED"].includes(String(row.status)),
      "It is too late to cancel this order.",
    );
    db.prepare("UPDATE orders SET status='CANCELLED' WHERE id=? AND uid=?").run(
      id,
      uid,
    );
  }
  return {
    ...JSON.parse(String(row.summary)),
    order_id: id,
    status: cancel ? "CANCELLED" : row.status,
    created_at: row.created,
  };
}
const previewSchema = cartSchema.extend({
  confirmation_id: z.string(),
  expires_at: z.number(),
  address: z.string(),
  requires_second_confirmation: z.boolean(),
  message: z.string(),
});
export type Preview = z.infer<typeof previewSchema>;
function summary(uid: string) {
  const c = cart(uid);
  insist(c.items.length, "Your cart is empty.");
  const p = profile(uid);
  return { ...c, address: p.address + ", " + p.city };
}
function preview(uid: string, stage = 1): Preview {
  const c = summary(uid);
  const confirmation_id = random(),
    expires_at =
      Date.now() +
      1000 * Math.max(1, Number(process.env.CONFIRM_SECONDS) || 300);
  db.prepare("INSERT OR REPLACE INTO previews VALUES(?,?,?,?,?)").run(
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
function place(uid: string, id: string) {
  const record = db
    .prepare("SELECT * FROM previews WHERE uid=? AND hash=?")
    .get(uid, digest(id));
  insist(
    record && Number(record.expires) > Date.now(),
    "Missing, expired or invalid approval. Preview the cart again.",
  );
  const c = summary(uid);
  insist(JSON.stringify(c) === record.snapshot, "Cart changed. Preview again.");
  if (c.total > 2000 && record.stage === 1)
    return { placed: false as const, second_preview: preview(uid, 2) };
  const orderId = "TG-" + random().slice(0, 12);
  db.prepare("INSERT INTO orders VALUES(?,?,?,?,?)").run(
    orderId,
    uid,
    JSON.stringify(c),
    Date.now(),
    "PLACED",
  );
  db.prepare("DELETE FROM cart WHERE uid=?").run(uid);
  invalidate(uid);
  return { placed: true as const, ...lookup(uid, orderId) };
}
function tool<I extends z.ZodObject, O extends z.ZodObject>(
  description: string,
  input: I,
  output: O,
  run: (uid: string, args: z.output<I>) => z.input<O>,
) {
  return {
    description,
    input,
    output,
    execute: (uid: string, args: unknown) =>
      atomic(() => output.parse(run(uid, input.parse(args)))),
  };
}
const orderId = z.object({ order_id: z.string() }).strict();
export const tools = {
  search_restaurants: tool(
    "Open restaurants and eligible dishes in your city. Filters only narrow your profile. ETA in minutes, prices in INR.",
    filters,
    z.object({ restaurants: z.array(matchSchema) }),
    (uid, args) => search(profile(uid), args),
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
    (uid, { restaurant_id }) => {
      const r = byId.get(restaurant_id),
        p = profile(uid);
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
  ),
  add_to_cart: tool(
    "Add to one restaurant cart. Use mode set for absolute quantities, or quantity 0 to remove. Changes void approval.",
    edit,
    cartSchema,
    change,
  ),
  view_cart: tool(
    "Read your current cart.",
    z.object({}).strict(),
    cartSchema,
    cart,
  ),
  preview_order: tool(
    "Preview the exact cart and get a short-lived confirmation_id. Ask the user to approve the total and address.",
    z.object({}).strict(),
    previewSchema,
    (uid) => preview(uid),
  ),
  place_order: tool(
    "Only after explicit yes. If placed=false, show second_preview and ask AGAIN, then use its new confirmation_id.",
    z.object({ confirmation_id: z.string().min(1) }).strict(),
    orderSchema
      .partial()
      .extend({
        placed: z.boolean(),
        second_preview: previewSchema.optional(),
      }),
    (uid, args) => place(uid, args.confirmation_id),
  ),
  track_order: tool(
    "Look up one of your orders.",
    orderId,
    orderSchema,
    (uid, a) => lookup(uid, a.order_id),
  ),
  cancel_order: tool(
    "Cancel your order before preparation starts.",
    orderId,
    orderSchema,
    (uid, a) => lookup(uid, a.order_id, true),
  ),
};
export type Tool = keyof typeof tools;
