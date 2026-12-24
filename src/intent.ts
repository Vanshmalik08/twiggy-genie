import { narrow, propose, type Reporter } from "./planner.ts";
import {
  allergens,
  dishes,
  normalize,
  restaurants,
  type Filters,
} from "./catalog.ts";

const names = [
  ...new Set(dishes.map((d) => d.name.toLowerCase().split(" (")[0])),
].sort((a, b) => b.length - a.length);
const numbers: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  ek: 1,
  do: 2,
  teen: 3,
};
export function numeric(text: string) {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, "$1")
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|ek|teen)\b/g,
      (m) => String(numbers[m]),
    )
    .replace(/\bbiryanis\b/g, "biryani");
}
export async function parse(text: string, report: Reporter = () => {}) {
  const t = numeric(text)
    .replace(/\bdo (?=dosa|paneer|biryani|idli)/g, "2 ")
    .replace(/\b(kuch|koi)\b/g, "something")
    .replace(/\b(kam teekha|kam tikha)\b/g, "mild")
    .replace(/\b(teekha|tikha|teekhi|chatpata)\b/g, "spicy")
    .replace(/\b(meetha|mithai|sweet|desserts)\b/g, "dessert")
    .replace(/\bjaldi\b/g, "quick")
    .replace(/\b(?:a bit of a kick|with a kick)\b/g, "spicy");
  const f: Filters = {};
  const amount =
    t.match(
      /(?:under|below|less than|within|up to|max(?:imum)?|budget(?: of)?|upto|₹)\s*(?:rs\.?|₹)?\s*(\d+)\b(?!\s*(?:min|hour|star))/,
    ) ?? t.match(/(\d+)\s*(?:rupees|ke andar|se kam)/);
  if (amount)
    f.max_price = Math.max(
      0,
      +amount[1] - (/under|below|less than|se kam/.test(amount[0]) ? 1 : 0),
    );
  const minutes = t.match(/(\d+)\s*(?:mins?|minutes?)\b/);
  if (minutes) f.max_eta_minutes = +minutes[1];
  else if (/quick|fast|half an hour/.test(t)) f.max_eta_minutes = 30;
  const rating = t.match(/(\d(?:\.\d)?)\s*\+?\s*(?:stars?|rated|rating)/);
  if (rating) f.min_rating = +rating[1];
  if (
    /\b(mild|light|low spice|less spicy|not spicy|no spice|kam teekha)\b/.test(
      t,
    )
  )
    f.max_spice = 2;
  else if (/\b(spicy|hot|fiery)\b/.test(t)) f.min_spice = 4;
  if (/\bjain\b/.test(t)) f.diet = "jain";
  else if (/eggetarian/.test(t)) f.diet = "eggetarian";
  else if (/\b(veg|vegetarian|shakahari)\b/.test(t) && !/non[ -]?veg/.test(t))
    f.diet = "veg";
  const excluded = new Set<string>();
  for (const a of [
    ...allergens,
    "peanuts",
    "eggs",
    "milk",
    "nuts",
    "tree nuts",
    "soya",
    "wheat",
    "lactose",
    "tree nut",
  ]) {
    if (
      new RegExp(
        "(?:\\b(?:no|without|allergic to|avoid|exclude|bina|and|or)|,)\\s*" +
          a +
          "\\b|\\b" +
          a +
          "[ -](?:free|allergy|mat)",
      ).test(t)
    )
      excluded.add(normalize(a));
  }
  if (/vegan/.test(t))
    return {
      question:
        "I can’t verify vegan preparation here. Would you like to see vegetarian dishes with no listed dairy or egg?",
    };
  if (excluded.size) f.exclude_allergens = [...excluded];
  const unknown = t.match(/(?:allergic to|without|no)\s+([a-z_]+)/)?.[1];
  if (
    unknown &&
    !["spice", "tree", "onion", "garlic", "meat"].includes(unknown) &&
    !excluded.has(normalize(unknown))
  )
    return {
      question:
        "I can’t verify that restriction. Which listed allergen should I filter out?",
    };
  if (/no (onion|garlic)|without (onion|garlic)/.test(t)) f.diet = "jain";
  if (/no meat/.test(t)) f.diet = "veg";
  const explicitQuantity =
    t.match(
      /(?:\bfor |\bx\s*|\bquantity )(\d+)\b(?!\s*(?:min|rupee|star))/,
    )?.[1] ??
    t.match(
      /(?:^|\b(?:order|add|get|want|me|bring|send)\s+)(\d+)\s+(?!min|rupee|star|ke |se )/,
    )?.[1];
  const r = restaurants.find(
    (r) =>
      t.includes(r.name.toLowerCase()) &&
      new RegExp(r.name.toLowerCase() + "\\b").test(t),
  );
  if (r) f.restaurant_id = r.id;
  else if (
    /\bfrom\s+.+/.test(t) &&
    !t.includes("from my") &&
    !/from (a|the|any|an) /.test(t)
  )
    return {
      question:
        "I can’t match that restaurant here. Which other restaurant should I check?",
    };
  const clean = (r ? t.replace(r.name.toLowerCase(), "") : t)
    .replace(/\b(?:crispy |fermented )*rice crepes?\b/g, "dosa")
    .replace(/\bsteamed rice cakes?\b/g, "idli")
    .replace(/\bcottage cheese\b/g, "paneer")
    .replace(/(?:without|no|allergic to|avoid)\s+[a-z_]+/g, "")
    .replace(/\b(?:egg|peanut|gluten|dairy|soy)[ -]free/g, "");
  const query =
    names.find((n) => clean.includes(n)) ??
    [
      "chicken biryani",
      "north indian",
      "south indian",
      "street food",
      "fried rice",
      "chinese",
      "dessert",
      "healthy",
      "biryani",
      "paneer",
      "dosa",
      "idli",
      "chicken",
      "prawn",
      "egg",
      "mutton",
      "noodles",
      "brownie",
      "salad",
      "thali",
      "paratha",
      "dal",
      "chole",
      "vada",
      "fish",
      "rice",
      "chaat",
      "manchurian",
      "jamun",
      "roll",
      "chikki",
      "crab",
    ].find((n) => new RegExp("\\b" + n + "s?\\b").test(clean));
  if (query) f.query = query;
  if (
    !query &&
    !r &&
    /\b(pizza|burger|pasta|sushi|sandwich|tacos?|momos?|maggi|ramen|samosas?)\b/.test(
      t,
    )
  )
    return {
      question:
        "I can’t find that dish in this catalogue. Which other dish should I look for?",
    };
  const generic =
    /\b(dishes|options|restaurants?|lunch|dinner|breakfast|meal|food|spicy|jain|anything|something|surprise|quick|mild|vegetarian|veg|snack)\b/.test(
      t,
    );
  const vague = /^(something nice|something|anything|kuch bhi)[.!?]*$/.test(
    t.trim(),
  );
  if (vague)
    return {
      question: "What kind of food would you like, spicy, mild or sweet?",
    };
  const ai = await propose(text, report);
  if (
    ai?.action === "clarify" ||
    (!query && !r && !generic && (!ai?.query || ai.query === "any"))
  )
    return { question: "Which dish or cuisine are you in the mood for?" };
  const criteria = ai ? narrow(f, ai, t) : f;
  if (
    !Object.keys(criteria).length &&
    !/surprise|lunch|dinner|breakfast/.test(t)
  )
    return {
      question: "What kind of food would you like, spicy, mild or sweet?",
    };
  if ((criteria.min_spice ?? 1) > (criteria.max_spice ?? 5))
    return { question: "What spice level would you like, from 1 to 5?" };
  return {
    f: criteria,
    quantity: explicitQuantity
      ? Number(explicitQuantity)
      : ((/\b(?:pair|couple|dozen|servings|portions|plates|do|log|people|serves)\b/.test(
          t,
        )
          ? ai?.quantity
          : undefined) ?? 1),
    browse:
      ai?.action === "browse" || Boolean(ai && !query && !r && criteria.query),
    sort: /\b(cheapest|lowest price)\b/.test(t)
      ? ("cheapest" as const)
      : /\b(fastest|soonest)\b/.test(t)
        ? ("fastest" as const)
        : ai?.sort,
  };
}
