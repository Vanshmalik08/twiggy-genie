import { z } from "zod";
import rawRestaurants from "../data/restaurants.json" with { type: "json" };
import rawDishes from "../data/dishes.json" with { type: "json" };

export const centers = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
};
export const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export const allergens = [
  "peanut",
  "tree_nut",
  "egg",
  "dairy",
  "soy",
  "shellfish",
  "gluten",
  "fish",
  "sesame",
] as const;
export function normalize(value: string) {
  const key = value.trim().toLowerCase().replace(/[ -]+/g, "_");
  return (
    (
      {
        nuts: "nuts",
        peanuts: "peanut",
        eggs: "egg",
        tree_nuts: "tree_nut",
        milk: "dairy",
        lactose: "dairy",
        soya: "soy",
        wheat: "gluten",
        prawn: "shellfish",
        shrimp: "shellfish",
        cashew: "tree_nut",
        almond: "tree_nut",
      } as Record<string, string>
    )[key] ?? key
  );
}
export const allergyList = z.array(z.string().trim().min(1).max(48)).max(30);
export const profileSchema = z
  .object({
    city: z.enum(Object.keys(centers) as (keyof typeof centers)[]),
    address: z.string().trim().min(1).max(180).default("City centre"),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    diet,
    allergens: allergyList.default([]),
    budget: z.int().positive().max(100000).default(500),
  })
  .strict()
  .refine(
    (p) => (p.lat === undefined) === (p.lng === undefined),
    "Supply both coordinates",
  );
export type Profile = z.infer<typeof profileSchema>;
export const restaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number(),
});
export const dishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "nonveg", "egg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
});
export type Dish = z.infer<typeof dishSchema>;
export type Restaurant = z.infer<typeof restaurantSchema>;
// Strict field projection: no free-text description ever enters tools or the planner.
export const restaurants = rawRestaurants.map((r) => restaurantSchema.parse(r));
export const dishes = rawDishes.map((d) => dishSchema.parse(d));
export const dishById = new Map(dishes.map((d) => [d.id, d]));
export const byId = new Map(restaurants.map((r) => [r.id, r]));
export const menus = new Map(
  restaurants.map((r) => [
    r.id,
    dishes.filter((d) => d.restaurant_id === r.id),
  ]),
);
export function travel(r: Restaurant, p: Profile) {
  const [lat, lng] = centers[p.city],
    a = p.lat ?? lat,
    b = p.lng ?? lng,
    rad = Math.PI / 180;
  const h =
    Math.sin(((r.lat - a) * rad) / 2) ** 2 +
    Math.cos(a * rad) *
      Math.cos(r.lat * rad) *
      Math.sin(((r.lng - b) * rad) / 2) ** 2;
  const km = 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
  return {
    distance_km: Math.round(km * 100) / 100,
    travel_minutes: Math.ceil((km * 60) / 25),
  };
}
export function fits(d: Dish, restriction: Profile["diet"]) {
  switch (restriction) {
    case "veg":
      return d.veg_type === "veg";
    case "jain":
      return d.veg_type === "veg" && d.jain_friendly;
    case "eggetarian":
      return d.veg_type !== "nonveg";
    case "nonveg":
      return true;
  }
}
export function blocked(
  d: Dish,
  p: Profile,
  extra: string[] = [],
): string | null {
  if (!fits(d, p.diet)) return "Incompatible with your " + p.diet + " diet.";
  const known = new Set(d.allergens.map(normalize));
  if (d.veg_type === "egg" || /\begg\b/i.test(d.name)) known.add("egg");
  if (/paneer|butter|rasmalai/i.test(d.name)) known.add("dairy");
  if (/prawn|crab/i.test(d.name)) known.add("shellfish");
  if (/fish/i.test(d.name)) known.add("fish");
  if (/peanut/i.test(d.name)) known.add("peanut");
  for (const a of [...p.allergens, ...extra].map(normalize)) {
    if (a === "nuts") {
      if (known.has("peanut") || known.has("tree_nut")) return "Contains nuts.";
      continue;
    }
    if (!allergens.some((v) => v === a) || ["sesame", "fish"].includes(a))
      return "Cannot verify " + a + " with this catalogue.";
    if (known.has(a)) return "Contains " + a + ".";
  }
  return null;
}
export const filters = z
  .object({
    city: z.string().optional(),
    query: z
      .string()
      .max(100)
      .optional()
      .describe("Dish, cuisine or restaurant substring"),
    restaurant_id: z.string().optional(),
    cuisine: z.string().optional(),
    veg: z.boolean().optional(),
    diet: diet.optional(),
    exclude_allergens: allergyList.optional(),
    max_price: z.int().nonnegative().optional(),
    min_price: z.int().nonnegative().optional(),
    min_rating: z.number().min(0).max(5).optional(),
    max_eta_minutes: z.int().nonnegative().optional(),
    min_spice: z.int().min(1).max(5).optional(),
    max_spice: z.int().min(1).max(5).optional(),
    limit: z.int().min(1).max(20).optional(),
  })
  .strict();
export type Filters = z.infer<typeof filters>;
export const matchSchema = restaurantSchema.extend({
  distance_km: z.number(),
  travel_minutes: z.number(),
  eta_minutes: z.number(),
  min_price: z.number(),
  dishes: z.array(dishSchema.extend({ eta_minutes: z.number() })),
});
export function search(p: Profile, f: Filters) {
  const found = [];
  for (const r of restaurants) {
    if (
      !r.is_open ||
      r.city !== p.city ||
      (f.city && f.city.toLowerCase() !== r.city.toLowerCase()) ||
      (f.restaurant_id && r.id !== f.restaurant_id) ||
      r.rating < (f.min_rating ?? 0) ||
      (f.cuisine && !r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase()))
    )
      continue;
    const t = travel(r, p);
    const choices = menus
      .get(r.id)!
      .filter((d) => {
        const query = f.query?.toLowerCase().trim() ?? "";
        return (
          [d.name, r.cuisine, r.name, d.id, r.id].some((v) =>
            v.toLowerCase().includes(query),
          ) &&
          !blocked(d, p, f.exclude_allergens) &&
          (!f.veg || fits(d, "veg")) &&
          (!f.diet || fits(d, f.diet)) &&
          d.price <= Math.min(p.budget, f.max_price ?? Infinity) &&
          d.price >= (f.min_price ?? 0) &&
          d.spice_level >= (f.min_spice ?? 1) &&
          d.spice_level <= (f.max_spice ?? 5) &&
          d.prep_minutes + t.travel_minutes <= (f.max_eta_minutes ?? Infinity)
        );
      })
      .map((d) => ({ ...d, eta_minutes: d.prep_minutes + t.travel_minutes }))
      .sort((a, b) => b.rating - a.rating || a.price - b.price);
    if (choices.length)
      found.push({
        ...r,
        ...t,
        eta_minutes: Math.min(...choices.map((d) => d.eta_minutes)),
        min_price: Math.min(...choices.map((d) => d.price)),
        dishes: choices.slice(0, 4),
      });
  }
  return {
    restaurants: found
      .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes)
      .slice(0, f.limit ?? 10),
  };
}
