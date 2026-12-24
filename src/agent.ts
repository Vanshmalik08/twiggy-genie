import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { db } from "./storage.ts";
import { digest, profile, Rule } from "./db.ts";
import { numeric, parse } from "./intent.ts";
import { history, type Preview, type Tool, type tools } from "./commerce.ts";
import type { Reporter } from "./planner.ts";
import type { Filters } from "./catalog.ts";
type Output<K extends Tool> = Awaited<ReturnType<(typeof tools)[K]["execute"]>>;
type State = {
  approval?: string;
  filters?: Filters;
  choice?: string[];
  quantity?: number;
};
type Emit = (event: string, value: unknown) => void;
export async function turn(
  uid: string,
  token: string,
  text: string,
  url: string,
  emit: Emit,
) {
  const client = new Client({ name: "genie-web", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: "Bearer " + token } },
  });
  const key = digest(token);
  const state: State = JSON.parse(
    String(
      (await db.get("SELECT conversation FROM sessions WHERE hash=?", key))
        ?.conversation ?? "{}",
    ),
  );
  async function save(s: State) {
    await db.run(
      "UPDATE sessions SET conversation=? WHERE hash=?",
      JSON.stringify(s),
      key,
    );
  }
  async function call<K extends Tool>(
    name: K,
    args: Record<string, unknown> = {},
  ): Promise<Output<K>> {
    const start = performance.now();
    const res = await client.callTool({ name, arguments: args });
    const data = res.structuredContent as Record<string, unknown>;
    emit("tool", {
      name,
      args: name === "place_order" ? {} : args,
      ms: Math.round(performance.now() - start),
      ok: !res.isError,
      count: Array.isArray(data?.restaurants)
        ? data.restaurants.length
        : undefined,
    });
    if (res.isError || !data)
      throw new Rule(
        String((res.content as { text: string }[])[0]?.text || "Try again."),
      );
    return data as Output<K>;
  }
  async function show(c: Preview, second = false, f?: Filters) {
    await save({ approval: c.confirmation_id, filters: f });
    const { confirmation_id, ...safe } = c;
    emit("preview", safe);
    return (
      (second ? "This is over ₹2,000. Please confirm a second time. " : "") +
      "Place this ₹" +
      c.total +
      " order from " +
      c.restaurant!.name +
      "? Reply “yes” to confirm."
    );
  }
  async function review(f?: Filters) {
    return show(await call("preview_order"), false, f);
  }
  async function run(): Promise<string> {
    const t = numeric(text.trim())
      .replace(/[.!?]+$/, "")
      .trim();
    if (/^(yes|yes please|haan|ha|confirm|yes, place it)$/.test(t)) {
      if (!state.approval)
        return "I need to show you a current preview first. Would you like to review your cart?";
      await save({});
      const result = await call("place_order", {
        confirmation_id: state.approval,
      });
      if (!result.placed) return show(result.second_preview!, true);
      emit("order", result);
      return "Order placed! I’ll keep you updated here.";
    }
    await save({ filters: state.filters });
    if (/^(no|no thanks|stop|nahi|never mind|nope|cancel)$/.test(t))
      return "I haven’t placed an order. Your cart is unchanged.";
    if (/^(hi|hello|hey|namaste)$/.test(t))
      return "Hi! What are you craving today?";
    if (/\b(track|status|where is|cancel order|cancel my order)\b/.test(t)) {
      const id =
        text.match(/TG-[\w-]+/)?.[0] ?? (await history(uid))[0]?.order_id;
      if (!id) return "You don’t have an order yet.";
      const o = await call(
        t.includes("cancel") ? "cancel_order" : "track_order",
        { order_id: id },
      );
      emit("order", o);
      return (
        "Your order is " + o.status.toLowerCase().replaceAll("_", " ") + "."
      );
    }
    const cart = await call("view_cart");
    const p = await profile(uid);
    if (/^(clear|empty)( my| the)? cart$/.test(t)) {
      if (cart.items.length)
        await call("add_to_cart", {
          dish_id: cart.items[0].id,
          quantity: 0,
          mode: "replace_cart",
        });
      await save({});
      return "Your cart is empty.";
    }
    if (
      /^(preview|checkout|check out|show cart|view cart|review|place order|order now|review my cart)$/.test(
        t,
      )
    )
      return review(state.filters);
    if (/usual|reorder|order again/.test(t)) {
      const last = (await history(uid)).find((o) => o.status !== "CANCELLED");
      if (!last)
        return "There’s no past order to repeat. What should we start with?";
      if (cart.items.length) return "Please clear your cart before reordering.";
      if (last.items.length !== 1)
        return "Your last order had several dishes. Which one should I repeat?";
      await call("add_to_cart", {
        dish_id: last.items[0].id,
        quantity: last.items[0].quantity,
      });
      return review();
    }
    const edit = t.match(/^(?:make (?:that|it)|change (?:it )?to|set) (\d+)$/);
    const ordinal = ["first", "second", "third", "fourth"].findIndex((word) =>
      t.includes(word),
    );
    const selected =
      state.choice?.[
        ordinal >= 0 ? ordinal : /^[1-4]$/.test(t) ? Number(t) - 1 : -1
      ];
    const direct = selected
      ? ["", "add", selected]
      : t.match(/^(add|set|remove) (d\d{4})(?: (\d+))?$/);
    const swap = /\b(swap|replace|less spicy|milder|kam spicy)\b/.test(t);
    const mentioned = cart.items.filter((i) =>
      i.name
        .toLowerCase()
        .split(" ")
        .some((word) => word.length > 3 && t.includes(word)),
    );
    const target =
      mentioned.length === 1
        ? mentioned[0]
        : cart.items.length === 1 && !/^remove /.test(t)
          ? cart.items[0]
          : undefined;
    if (edit || direct || /^remove /.test(t)) {
      if (!direct && !target) return "Which dish should I change?";
      const quantity = t.startsWith("remove")
        ? 0
        : Number(
            edit?.[1] ??
              direct?.[3] ??
              (direct?.[1] === "add" ? state.quantity : undefined) ??
              1,
          );
      const id = direct?.[2].toUpperCase() ?? target!.id;
      const d = cart.items.find((i) => i.id === id);
      if (direct?.[1] !== "add" && !d)
        return "Which item in your cart should I change?";
      if (
        direct?.[1] === "add" &&
        (!state.choice?.includes(id) || quantity !== state.quantity)
      )
        return "Please choose a dish from the current suggestions or tell me its name.";
      if (quantity > 50)
        return "I can add up to 50 per dish. How many would you like?";
      if (
        d &&
        direct?.[1] !== "add" &&
        state.filters?.max_price !== undefined &&
        cart.total - d.subtotal + quantity * d.price > state.filters.max_price
      )
        return "That would exceed your requested total. What quantity would you prefer?";
      const c = await call("add_to_cart", {
        dish_id: id,
        mode: direct?.[1] === "add" ? "add" : "set",
        quantity,
      });
      return c.items.length ? review(state.filters) : "Your cart is empty.";
    }
    const report: Reporter = (event) => emit("planner", event);
    let browse = false;
    let sort: "fastest" | "cheapest" | "rating" | undefined;
    let f: Filters, qty: number;
    if (swap) {
      if (!target) return "Which dish should I swap?";
      const milder = /less spicy|milder|kam spicy/.test(t);
      if (milder && target.spice_level === 1)
        return "That dish is already at the mildest spice level.";
      const replacement = milder
        ? undefined
        : await parse(t.split(/ for | with /).at(-1)!, report);
      f = {
        ...state.filters,
        query: undefined,
        min_spice: undefined,
        ...(milder ? { max_spice: target.spice_level - 1 } : replacement?.f),
      };
      if (!milder && (!replacement?.f || !/(?: for | with )/.test(t)))
        return "What would you like instead?";
      qty = target.quantity;
    } else {
      const parsed = await parse(text, report);
      browse = parsed.browse ?? false;
      sort = parsed.sort;
      if (!parsed.f) return parsed.question!;
      f = parsed.f;
      if (cart.items.length && state.filters) {
        const previous = state.filters;
        f = {
          ...f,
          exclude_allergens: [
            ...new Set([
              ...(previous.exclude_allergens ?? []),
              ...(f.exclude_allergens ?? []),
            ]),
          ],
          diet: f.diet ?? previous.diet,
          max_price: f.max_price ?? previous.max_price,
          max_eta_minutes: f.max_eta_minutes ?? previous.max_eta_minutes,
        };
      }
      qty = parsed.quantity!;
    }
    if (qty < 1 || qty > 50)
      return "How many portions would you like, from 1 to 50?";
    if (cart.restaurant && (!swap || cart.items.length > 1)) {
      if (f.restaurant_id && f.restaurant_id !== cart.restaurant.id)
        return "Your cart is from another restaurant. Clear it first to switch.";
      f.restaurant_id = cart.restaurant.id;
    }
    const remaining = cart.total - (swap ? target!.subtotal : 0);

    const cap = Math.min(f.max_price ?? p.budget, p.budget);
    const search = {
      ...f,
      max_price: Math.max(0, Math.floor((cap - remaining) / qty)),
    };
    const result = await call("search_restaurants", search);
    // Full-text restaurant search also matches outlet names. A dish request
    // for dosa should never return a dessert from "Dosa Junction".
    const term = f.query?.toLowerCase();
    const options = result.restaurants
      .flatMap((r) =>
        r.dishes
          .filter(
            (d) =>
              !term ||
              d.name.toLowerCase().includes(term) ||
              r.cuisine.toLowerCase().includes(term),
          )
          .map((d) => ({ ...d, restaurant: r.name })),
      )
      .filter((d) => !swap || d.id !== target?.id);
    if (sort === "cheapest") options.sort((a, b) => a.price - b.price);
    if (sort === "fastest")
      options.sort((a, b) => a.eta_minutes - b.eta_minutes);
    if (sort === "rating") options.sort((a, b) => b.rating - a.rating);
    if (!options.length) {
      const conflict =
        f.query &&
        ((/prawn|crab/.test(f.query) && p.allergens.includes("shellfish")) ||
          (/egg/.test(f.query) && p.allergens.includes("egg")));
      return (
        (conflict ? "That conflicts with your allergy. " : "") +
        "I couldn’t find a safe match " +
        (cart.restaurant ? "at " + cart.restaurant.name : "in " + p.city) +
        " within ₹" +
        cap +
        ". " +
        (qty >= 10
          ? "Orders above ₹2,000 also need a second confirmation. "
          : "") +
        "Would you like to try another dish?"
      );
    }
    if (
      (browse ||
        /\b(show|find|list|suggest|options|recommend|browse|what)\b/.test(t)) &&
      !t.includes("order")
    ) {
      emit("choices", options.slice(0, 4));
      await save({
        filters: f,
        quantity: qty,
        choice: options.slice(0, 4).map((d) => d.id),
      });
      return "Which of these matches would you like?";
    }
    const pick = options[0];
    await call("add_to_cart", {
      dish_id: pick.id,
      quantity: qty,
      ...(swap ? { replace_dish_id: target!.id } : {}),
    });
    return review(f);
  }
  try {
    await client.connect(transport);
    return await run();
  } catch (e) {
    if (e instanceof Rule) return e.message;
    throw e;
  } finally {
    await client.close();
  }
}
