import {
  createIcons,
  Utensils,
  MapPin,
  ChevronDown,
  History,
  UserRound,
  ShoppingBag,
  Timer,
  IndianRupee,
  Sparkles,
  Plus,
  Mic,
  SendHorizontal,
  X,
  SlidersHorizontal,
  Leaf,
  ShieldCheck,
  Wallet,
  Salad,
} from "lucide";
import type { Cart, Order, Preview } from "../src/commerce.ts";
import type { Profile } from "../src/catalog.ts";
const icons = {
  Utensils,
  MapPin,
  ChevronDown,
  History,
  UserRound,
  ShoppingBag,
  Timer,
  IndianRupee,
  Sparkles,
  Plus,
  Mic,
  SendHorizontal,
  X,
  SlidersHorizontal,
  Leaf,
  ShieldCheck,
  Wallet,
  Salad,
};
const draw = () => createIcons({ icons });
const $ = <T extends HTMLElement = HTMLElement>(q: string) =>
  document.querySelector<T>(q)!;
const esc = (v: unknown) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const dietNames = {
  veg: "Vegetarian",
  jain: "Jain",
  nonveg: "Non-veg",
  eggetarian: "Eggetarian",
};
const dialog = $<HTMLDialogElement>("dialog"),
  input = $<HTMLInputElement>("#prompt"),
  messages = $("#messages");
const example = {
  city: "Bengaluru",
  diet: "veg",
  allergens: [],
  budget: 500,
  address: "City centre",
};
let token = localStorage.getItem("session") || "",
  guest = true,
  p: Profile,
  cart: Cart,
  orders: Order[] = [],
  busy = false,
  stream: AbortController,
  speak = localStorage.getItem("sound") === "on";
let toastTimer = 0;
function notify(text: string) {
  if (dialog.open) {
    $("#feedback").textContent = text;
    return;
  }
  $("#toast").hidden = false;
  $("#toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ($("#toast").hidden = true), 4000);
}
async function request(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
  signal?: AbortSignal,
) {
  const response = await fetch("/api/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!response.ok) {
    if (response.status === 401) localStorage.removeItem("session");
    throw Error(
      (await response.json().catch(() => ({}))).error ||
        "Please try again shortly.",
    );
  }
  return response;
}
const api = async (path: string, body?: unknown, method?: string) =>
  (await request(path, body, method)).json();
async function events(
  response: Response,
  callback: (type: string, data: any) => void,
) {
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const frames = buffer.split("\n\n");
    buffer = frames.pop()!;
    for (const frame of frames) {
      const [type, data] = frame.split("\n");
      if (type.startsWith("event: "))
        callback(type.slice(7), JSON.parse(data.slice(6)));
    }
  }
}
function panel(open: boolean) {
  $("aside").classList.toggle("open", open);
  $("#scrim").hidden = !open;
}
$("#mobile").onclick = () => panel(true);
$("#closecart").onclick = $("#scrim").onclick = () => panel(false);
const price = (v: number) => "₹" + v.toLocaleString("en-IN");
function cartUI(c: Cart) {
  cart = c;
  const count = cart.items.reduce((n, i) => n + i.quantity, 0);
  $("#count").textContent = $("#mobile b").textContent = String(count);
  $("#cart").innerHTML = count
    ? `<h3>${esc(cart.restaurant?.name)}</h3><small>${cart.eta_minutes} min · ${esc(p.city)}</small>` +
      cart.items
        .map(
          (i) =>
            `<div class="item"><div><b>${esc(i.name)}</b><small>${price(i.subtotal)}</small></div><span class="stepper"><button aria-label="Decrease quantity" data-ask="set ${i.id} ${i.quantity - 1}">−</button>${i.quantity}<button aria-label="Increase quantity" data-ask="set ${i.id} ${i.quantity + 1}">+</button></span></div>`,
        )
        .join("") +
      `<div class="row">Total<strong>${price(cart.total)}</strong></div><button class="primary" data-ask="Review my cart">Review order</button><button class="secondary" data-ask="Clear cart">Clear cart</button>`
    : `<div class="empty"><img src="/bag.svg" alt=""><h3>Your cart is empty</h3><p>Tell Genie what you’d like and your picks will appear here.</p></div>`;
}
function prefs() {
  $("#city").textContent = p.city;
  $("#settings").innerHTML =
    `<div class="row"><i data-lucide="salad"></i>Diet<strong class="veg"><i data-lucide="leaf"></i>${dietNames[p.diet]}</strong></div><div class="row"><i data-lucide="shield-check"></i>Allergens<strong>${esc(p.allergens.join(", ").replaceAll("_", " ") || "None set")}</strong></div><div class="row"><i data-lucide="wallet"></i>Budget<strong>${price(p.budget)}</strong></div>`;
  draw();
}
function showModal(title: string, html: string) {
  $("#modal").innerHTML =
    "<h2>" + title + "</h2>" + html + '<p id="feedback" class="error"></p>';
  if (!dialog.open) dialog.showModal();
}
$("#close").onclick = () => dialog.close();
function form(
  title: string,
  content: string,
  action: string,
  submit: (data: FormData) => Promise<void>,
) {
  showModal(
    title,
    "<form>" +
      content +
      '<button class="primary">' +
      action +
      "</button></form>",
  );
  $<HTMLFormElement>("#modal form").onsubmit = async (e) => {
    e.preventDefault();
    const target = e.currentTarget as HTMLFormElement;
    try {
      await submit(new FormData(target));
      dialog.close();
    } catch (err) {
      notify((err as Error).message);
    }
  };
}
function profileForm() {
  const options = (
    a: string[],
    value: string,
    mapping?: Record<string, string>,
  ) =>
    a
      .map(
        (v) =>
          `<option value="${v}" ${v === value ? "selected" : ""}>${mapping?.[v] ?? v}</option>`,
      )
      .join("");
  form(
    "Preferences",
    `<label>City<select name="city">${options(["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"], p.city)}</select></label>
 <label>Delivery address<input name="address" required value="${esc(p.address)}" maxlength="180"></label><small>Demo ETAs use the city centre unless you add coordinates.</small>
 <details><summary>Delivery coordinates</summary><label>Latitude<input type="number" step="any" name="lat" value="${p.lat ?? ""}"></label><label>Longitude<input type="number" step="any" name="lng" value="${p.lng ?? ""}"></label></details>
 <label>Diet<select name="diet">${options(Object.keys(dietNames), p.diet, dietNames)}</select></label>
 <label>Order budget (₹)<input type="number" min="1" max="100000" name="budget" value="${p.budget}" required></label>
 <fieldset><legend>Allergens to avoid</legend>${["peanut", "tree_nut", "soy", "egg", "shellfish", "gluten", "dairy"].map((a) => `<label class="check"><input name="allergens" type="checkbox" value="${a}" ${p.allergens.includes(a) ? "checked" : ""}> ${a.replace("_", " ")}</label>`).join("")}</fieldset>
 <small>Based on listed ingredients only. Cross-contact cannot be ruled out.</small>${cart.items.length ? "<b>Saving clears your cart and pending approval.</b>" : ""}`,
    "Save preferences",
    async (d) => {
      const data = {
        ...Object.fromEntries(d),
        city: String(d.get("city")),
        budget: Number(d.get("budget")),
        allergens: d.getAll("allergens"),
        lat: d.get("lat") ? Number(d.get("lat")) : undefined,
        lng: d.get("lng") ? Number(d.get("lng")) : undefined,
      };
      if (p.city !== data.city && p.lat === data.lat && p.lng === data.lng) {
        data.lat = undefined;
        data.lng = undefined;
      }
      p = await api("profile", data, "PUT");
      prefs();
      cartUI(await api("cart"));
      fresh();
    },
  );
}
$("#location").onclick = $("#edit").onclick = profileForm;
function account() {
  showModal(
    guest ? "Guest account" : "Your account",
    `<div id="accountmenu">${guest ? '<p>You’re in a private demo session. Sign up to save future orders across devices.</p><button id="signup" class="primary">Create account</button><button id="login" class="secondary">Log in</button>' : '<button id="logout" class="secondary">Sign out</button>'}<button class="secondary" id="manage">Edit preferences</button><label class="check"><input type="checkbox" id="sound" ${speak ? "checked" : ""}> Read replies aloud</label><small>Demo only. All orders are simulated.</small></div>`,
  );
  $("#manage").onclick = profileForm;
  $("#sound").onchange = () => {
    speak = $<HTMLInputElement>("#sound").checked;
    localStorage.setItem("sound", speak ? "on" : "off");
  };
  if (!guest) {
    $("#logout").onclick = async () => {
      await api("logout", {});
      localStorage.removeItem("session");
      location.reload();
    };
    return;
  }
  for (const action of ["signup", "login"])
    $("#" + action).onclick = () =>
      form(
        action === "signup" ? "Create account" : "Log in",
        `<label>Email<input required name="email" type="email"></label><label>Password<input required name="password" type="password" minlength="10" maxlength="128"></label><small>Use at least 10 characters. Switching accounts starts a separate cart.</small>`,
        "Continue",
        async (d) => {
          const result = await api(action, {
            ...Object.fromEntries(d),
            profile: action === "signup" ? p : undefined,
          });
          localStorage.setItem("session", result.token);
          location.reload();
        },
      );
}
$("#account").onclick = account;
function orderHTML(o: Order) {
  return `<div class="order"><b>${esc(o.restaurant?.name)} · ${price(o.total)}</b><p>${esc(o.items.map((i) => i.quantity + " × " + i.name).join(", "))}</p><small>${o.order_id}</small><div class="row">${o.status.replaceAll("_", " ")}</div>${["PLACED", "ACCEPTED"].includes(o.status) ? `<button class="secondary" data-ask="Cancel order ${o.order_id}">Cancel order</button>` : ""}</div>`;
}
function orderList() {
  showModal(
    "Your orders",
    '<div id="orderlist">' +
      (orders.map(orderHTML).join("") ||
        "Your order history will appear here.") +
      "</div>",
  );
}
$("#orders").onclick = orderList;
function updateOrder(o: Order) {
  let el = document.getElementById(o.order_id);
  if (!el) {
    el = document.createElement("div");
    el.id = o.order_id;
    messages.append(el);
  }
  el.innerHTML = orderHTML(o);
  bottom();
}
async function watch() {
  stream?.abort();
  stream = new AbortController();
  const signal = stream.signal;
  try {
    await events(await request("events", undefined, "GET", signal), (_, v) => {
      if (!busy) cartUI(v.cart);
      if (JSON.stringify(v.profile) !== JSON.stringify(p)) {
        p = v.profile;
        prefs();
      }
      for (const o of v.orders)
        if (
          orders.find((a) => a.order_id === o.order_id)?.status !== o.status &&
          $("#intro").hidden
        )
          updateOrder(o);
      orders = v.orders;
      if (dialog.open && document.getElementById("orderlist")) orderList();
    });
  } catch {}
  if (!signal.aborted) setTimeout(watch, 3000);
}
async function fresh() {
  if (busy) return;
  await api("chat/reset", {});
  messages.innerHTML = "";
  $("#intro").hidden = false;
  $("#fresh").hidden = true;
  input.value = "";
  panel(false);
}
$("#home").onclick = $("#fresh").onclick = fresh;
const bottom = () => {
  $("#scroll").scrollTop = $("#scroll").scrollHeight;
};
function preview(d: Preview) {
  return `<div class="preview"><b>Order preview · ${esc(d.restaurant?.name)}</b>${d.items.map((i) => `<div class="row">${i.quantity} × ${esc(i.name)}<strong>${price(i.subtotal)}</strong></div><small>Spice ${i.spice_level}/5 · ${esc(i.allergens.length ? "Contains " + i.allergens.join(", ") : "No listed allergens")}</small>`).join("")}<p>${esc(d.address)} · ${d.eta_minutes} min</p><div class="row">Total<strong>${price(d.total)}</strong></div></div>`;
}
async function ask(text: string) {
  if (busy || !text.trim()) return;
  busy = true;
  panel(false);
  dialog.close();
  $("#intro").hidden = true;
  $("#fresh").hidden = false;
  for (const el of messages.querySelectorAll(".options")) el.remove();
  input.value = "";
  $<HTMLButtonElement>("#send").disabled = true;
  messages.insertAdjacentHTML(
    "beforeend",
    '<div class="user">' +
      esc(text) +
      '</div><div class="reply"><img src="/genie.svg" alt="Genie"><article><details><summary>Thinking…</summary></details><section></section><p></p><div class="options"></div></article></div>',
  );
  bottom();
  const article = messages.lastElementChild!.querySelector("article")!;
  const trace = article.querySelector("details")!,
    choices = article.querySelector(".options")!,
    answer = article.querySelector("p")!;
  let plannerLabel = "";
  let count = 0,
    review = false,
    order: Order | undefined;
  try {
    await events(await request("chat", { text }), (type, v) => {
      if (type === "planner") {
        plannerLabel =
          v.source === "model" ? " · " + v.model : " · Local parser";
        const line = document.createElement("div");
        line.textContent =
          v.source === "model"
            ? "AI search plan · " +
              v.model +
              " · " +
              v.ms +
              " ms" +
              (v.tokens ? " · " + v.tokens + " tokens" : "")
            : "Local search plan" +
              (v.reason === "unconfigured"
                ? ""
                : " · Model fallback (" +
                  [v.reason, v.status ? "HTTP " + v.status : "", v.detail]
                    .filter(Boolean)
                    .join(" · ") +
                  ")");
        trace.append(line);
      }
      if (type === "tool" || type === "planner") {
        if (type === "tool") count++;
        trace.querySelector("summary")!.textContent =
          count + " tool call" + (count === 1 ? "" : "s") + plannerLabel;
      }
      if (type === "tool") {
        const line = document.createElement("div");
        line.textContent =
          (v.ok ? "✓ " : "× ") +
          v.name.replaceAll("_", " ") +
          " · " +
          v.ms +
          " ms" +
          (v.count !== undefined ? " · " + v.count + " restaurants" : "") +
          (Object.keys(v.args).length ? " · " + JSON.stringify(v.args) : "");
        trace.append(line);
      }
      if (type === "preview") {
        article.querySelector("section")!.innerHTML = preview(v);
        review = true;
      }
      if (type === "choices")
        for (const i of v)
          choices.insertAdjacentHTML(
            "beforeend",
            `<button disabled data-ask="Add ${i.id}">${esc(i.name)} · ${price(i.price)} · ${i.eta_minutes} min</button>`,
          );
      if (type === "text" || type === "error") answer.textContent += v;
      if (type === "order") order = v;
      if (type === "done") cartUI(v);
      bottom();
    });
    if (review)
      choices.innerHTML =
        '<button data-ask="Yes">Yes, confirm</button><button data-ask="No">No, keep editing</button>';
    if (order) updateOrder(order);
    if (speak && "speechSynthesis" in window)
      speechSynthesis.speak(
        new SpeechSynthesisUtterance(answer.textContent || ""),
      );
  } catch (e) {
    answer.textContent = (e as Error).message;
  } finally {
    if (!count) trace.remove();
    for (const option of choices.querySelectorAll("button"))
      option.disabled = false;
    busy = false;
    $<HTMLButtonElement>("#send").disabled = false;
    bottom();
  }
}
document.addEventListener("click", (e) => {
  const button = (e.target as Element).closest<HTMLElement>("[data-ask]");
  if (button?.dataset.ask) void ask(button.dataset.ask);
});
$("#composer").onsubmit = (e) => {
  e.preventDefault();
  void ask(input.value);
};
$("#voice").onclick = () => {
  const Recognition =
    (window as any).SpeechRecognition ||
    (window as any).webkitSpeechRecognition;
  if (!Recognition) {
    notify("Voice input needs a browser with speech recognition.");
    return;
  }
  const rec = new Recognition();
  rec.lang = "en-IN";
  rec.onresult = (ev: any) => {
    input.value = ev.results[0][0].transcript;
    input.focus();
  };
  rec.onend = () => $("#voice").classList.remove("active");
  rec.onerror = () =>
    notify("Couldn’t hear you. Check microphone access or type a request.");
  rec.start();
  $("#voice").classList.add("active");
};
async function start() {
  draw();
  if (!token) {
    token = (await api("eval/token", example)).token;
    localStorage.setItem("session", token);
  }
  const data = await api("me");
  await api("chat/reset", {});
  p = data.profile;
  guest = data.guest;
  orders = data.orders;
  cartUI(data.cart);
  prefs();
  void watch();
}
start().catch((e) => {
  if (token && !localStorage.getItem("session")) location.reload();
  else notify(e.message);
});
