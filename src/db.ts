import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Profile } from "./catalog.ts";
const path = process.env.DB_PATH || "storage/twiggy.sqlite";
mkdirSync(dirname(path), { recursive: true });
export const db = new DatabaseSync(path);
db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE,password TEXT,profile TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users,expires INTEGER NOT NULL,conversation TEXT);
CREATE TABLE IF NOT EXISTS cart(uid TEXT REFERENCES users,dish TEXT,qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 50),PRIMARY KEY(uid,dish));
CREATE TABLE IF NOT EXISTS previews(uid TEXT PRIMARY KEY REFERENCES users,hash TEXT UNIQUE,expires INTEGER,snapshot TEXT,stage INTEGER);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users,summary TEXT NOT NULL,created INTEGER,status TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS history ON orders(uid,created DESC);`);
export function atomic<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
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
  const user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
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
function session(uid: string) {
  const token = random();
  db.prepare("INSERT INTO sessions(hash,uid,expires) VALUES (?,?,?)").run(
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
  return atomic(() => {
    const uid = random();
    insist(
      db
        .prepare("INSERT OR IGNORE INTO users VALUES(?,?,?,?)")
        .run(uid, email, password, JSON.stringify(profile)).changes,
      "Email already registered.",
    );
    return session(uid);
  });
}
export function user(token: string) {
  const row = db
    .prepare("SELECT uid FROM sessions WHERE hash=? AND expires>?")
    .get(digest(token), Date.now());
  return row ? String(row.uid) : null;
}
export function profile(uid: string): Profile {
  return JSON.parse(
    String(
      db.prepare("SELECT profile FROM users WHERE id=?").get(uid)!.profile,
    ),
  );
}
export function invalidate(uid: string) {
  db.prepare("DELETE FROM previews WHERE uid=?").run(uid);
  db.prepare("UPDATE sessions SET conversation=NULL WHERE uid=?").run(uid);
}
export function update(uid: string, p: Profile) {
  atomic(() => {
    db.prepare("UPDATE users SET profile=? WHERE id=?").run(
      JSON.stringify(p),
      uid,
    );
    db.prepare("DELETE FROM cart WHERE uid=?").run(uid);
    invalidate(uid);
  });
}
