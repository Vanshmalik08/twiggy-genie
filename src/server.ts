import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { create, digest, encode, login, Rule, update, user } from "./db.ts";
import { profileSchema } from "./catalog.ts";
import { db, database } from "./storage.ts";
import { cart, history, readCart, tools } from "./commerce.ts";
import { turn } from "./agent.ts";
import { handleMcp } from "./mcp.ts";

const app = express();
// Render sets RENDER=true. Only trust the nearest forwarding hop there.
// Direct local connections keep Express's default (ignore forwarded IPs).
if (process.env.RENDER === "true") app.set("trust proxy", 1);
const port = Number(process.env.PORT) || 3000;
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: { "upgrade-insecure-requests": null },
    },
  }),
);
app.use(express.static("dist"));
app.use(express.json({ limit: "24kb" }));
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (req.headers.origin) {
    try {
      if (
        ![req.headers.host, process.env.CODEX_PREVIEW_HOST].includes(
          new URL(req.headers.origin).host,
        )
      ) {
        res.sendStatus(403);
        return;
      }
    } catch {
      res.sendStatus(403);
      return;
    }
  }
  next();
});
// The default liveness probe must not keep a serverless database awake.
app.get("/health", async (req, res) => {
  if (req.query.check === "db") {
    try {
      await db.get("SELECT 1");
    } catch {
      res.status(503).json({ ok: false, database });
      return;
    }
  }
  res.json({ ok: true, database });
});
const credentials = z
  .object({
    email: z
      .email()
      .max(200)
      .transform((v) => v.toLowerCase()),
    password: z.string().min(10).max(128),
  })
  .strict();
const limit = rateLimit({ windowMs: 60000, limit: 30 });
app.post("/api/signup", limit, async (req, res) => {
  const {
    email,
    password,
    profile: p,
  } = credentials.extend({ profile: profileSchema }).parse(req.body);
  res.json(await create(p, email, await encode(password)));
});
app.post("/api/login", limit, async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  res.json(await login(email, password));
});
app.post(
  "/api/eval/token",
  rateLimit({ windowMs: 60000, limit: 300 }),
  async (req, res) => res.json(await create(profileSchema.parse(req.body))),
);
app.use(async (req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
  const uid = await user(token);
  if (!uid) {
    res
      .set("WWW-Authenticate", "Bearer")
      .status(401)
      .json({ error: "Please sign in." });
    return;
  }
  res.locals = { uid, token };
  next();
});
app.all("/mcp", (req, res) => handleMcp(req, res, res.locals.uid));
app.post("/api/logout", async (_, res) => {
  await db.run("DELETE FROM sessions WHERE hash=?", digest(res.locals.token));
  res.json({ ok: true });
});
app.post("/api/chat/reset", async (_, res) => {
  await db.run(
    "UPDATE sessions SET conversation=NULL WHERE hash=?",
    digest(res.locals.token),
  );
  res.json({ ok: true });
});
app.get("/api/me", async (_, res) => {
  const { uid } = res.locals;
  res.json({ ...(await readCart(uid)), orders: await history(uid) });
});
app.put("/api/profile", async (req, res) => {
  const p = profileSchema.parse(req.body);
  await update(res.locals.uid, p);
  res.json(p);
});
app.get("/api/restaurants", async (req, res) => {
  const f = Object.fromEntries(
    Object.entries(req.query).map(([k, v]) => [
      k,
      k === "veg"
        ? z.stringbool().parse(v)
        : /^(max_|min_|limit)/.test(k)
          ? Number(v)
          : v,
    ]),
  );
  res.json(await tools.search_restaurants.execute(res.locals.uid, f));
});
app.get("/api/restaurants/:restaurant_id/menu", async (req, res) =>
  res.json(await tools.get_menu.execute(res.locals.uid, req.params)),
);
app.get("/api/cart", async (_, res) => res.json(await cart(res.locals.uid)));
app.post("/api/cart", async (req, res) =>
  res.json(await tools.add_to_cart.execute(res.locals.uid, req.body)),
);
app.get("/api/orders", async (_, res) =>
  res.json(await history(res.locals.uid)),
);
app.post("/api/orders/preview", async (req, res) =>
  res.json(await tools.preview_order.execute(res.locals.uid, req.body ?? {})),
);
app.post("/api/orders", async (req, res) =>
  res.json(await tools.place_order.execute(res.locals.uid, req.body)),
);
app.get("/api/orders/:order_id", async (req, res) =>
  res.json(await tools.track_order.execute(res.locals.uid, req.params)),
);
app.post("/api/orders/:order_id/cancel", async (req, res) =>
  res.json(await tools.cancel_order.execute(res.locals.uid, req.params)),
);
function stream(res: express.Response) {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  return (event: string, value: unknown) => {
    res.write("event: " + event + "\ndata: " + JSON.stringify(value) + "\n\n");
  };
}
app.get("/api/events", (_, res) => {
  const { uid, token } = res.locals,
    send = stream(res);
  let last = "";
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      if ((await user(token)) !== uid) return res.end();
      const { cart, profile } = await readCart(uid);
      const orders = await history(uid);
      if (res.destroyed) return;
      const snapshot = JSON.stringify([
        orders.map((o) => o.status + o.order_id),
        cart,
        profile,
      ]);
      if (last !== snapshot) {
        send("state", { orders, cart, profile });
        last = snapshot;
      }
      timer = setTimeout(tick, 1500);
    } catch {
      res.end();
    }
  };
  const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 15000);
  res.on("close", () => {
    clearTimeout(timer);
    clearInterval(heartbeat);
  });
  void tick();
});
const busy = new Set<string>();
app.post(
  "/api/chat",
  rateLimit({ windowMs: 60000, limit: 300 }),
  async (req, res) => {
    const { uid, token } = res.locals;
    const { text } = z
      .object({ text: z.string().trim().min(1).max(500) })
      .strict()
      .parse(req.body);
    if (busy.has(uid)) {
      res.status(409).json({ error: "Please wait for your previous request." });
      return;
    }
    busy.add(uid);
    const send = stream(res);
    try {
      const message = await turn(
        uid,
        token,
        text,
        "http://127.0.0.1:" + port + "/mcp",
        send,
      );
      for (const part of message.match(/(?:\S+\s*){1,3}/g) ?? []) {
        send("text", part);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      send("done", await cart(uid));
    } catch (err) {
      console.error("Chat error", err instanceof Error ? err.name : "unknown");
      send(
        "error",
        "Could not complete the request. Check your cart before retrying.",
      );
    } finally {
      busy.delete(uid);
      res.end();
    }
  },
);
app.use(
  (
    err: unknown,
    _: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (err instanceof Rule) res.status(409).json({ error: err.message });
    else if (err instanceof z.ZodError)
      res.status(400).json({
        error: err.issues[0].path.join(".") + " " + err.issues[0].message,
      });
    else if (err instanceof SyntaxError)
      res.status(400).json({ error: "Invalid JSON." });
    else {
      console.error(err instanceof Error ? err.name : "unknown");
      res.status(500).json({ error: "Unexpected error." });
    }
  },
);

app.listen(port, "0.0.0.0", () => console.log("Twiggy ready on " + port));
