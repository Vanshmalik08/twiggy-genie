import { db, atomic } from "./storage.ts";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Profile } from "./catalog.ts";
export class Rule extends Error {}
export function insist(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Rule(message);
}
export const random = () => randomBytes(32).toString("base64url");
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
const derive = promisify(scrypt);
export async function encode(password: string, salt = random()) {
  return (
    salt + ":" + ((await derive(password, salt, 64)) as Buffer).toString("hex")
  );
}
export async function login(email: string, password: string) {
  const user = await db.get("SELECT * FROM users WHERE email=?", email);
  const candidate = await encode(
    password,
    String(user?.password ?? random()).split(":")[0],
  );
  insist(
    user &&
      timingSafeEqual(
        Buffer.from(String(user.password)),
        Buffer.from(candidate),
      ),
    "Invalid credentials.",
  );
  return session(String(user.id));
}
async function session(uid: string) {
  const token = random();
  await db.run(
    "INSERT INTO sessions(hash,uid,expires) VALUES (?,?,?)",
    digest(token),
    uid,
    Date.now() + 86400000 * 7,
  );
  return { token };
}
export function create(
  profile: Profile,
  email: string | null = null,
  password: string | null = null,
) {
  return atomic(null, async () => {
    const uid = random();
    insist(
      await db.run(
        "INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING",
        uid,
        email,
        password,
        JSON.stringify(profile),
      ),
      "Email already registered.",
    );
    return session(uid);
  });
}
export async function user(token: string) {
  if (!token) return null;
  const row = await db.get(
    "SELECT uid FROM sessions WHERE hash=? AND expires>?",
    digest(token),
    Date.now(),
  );
  return row ? String(row.uid) : null;
}
export async function profile(uid: string): Promise<Profile> {
  const row = await db.get("SELECT profile FROM users WHERE id=?", uid);
  insist(row, "User not found.");
  return JSON.parse(String(row.profile));
}
export async function invalidate(uid: string) {
  await db.run("DELETE FROM previews WHERE uid=?", uid);
  await db.run("UPDATE sessions SET conversation=NULL WHERE uid=?", uid);
}
export function update(uid: string, p: Profile) {
  return atomic(uid, async () => {
    await db.run(
      "UPDATE users SET profile=? WHERE id=?",
      JSON.stringify(p),
      uid,
    );
    await db.run("DELETE FROM cart WHERE uid=?", uid);
    await invalidate(uid);
  });
}
