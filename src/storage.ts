import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Pool, type PoolClient } from "pg";

type Value = string | number | null;
export type Row = Record<string, unknown>;
const schema = `
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE,password TEXT,profile TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users,expires BIGINT NOT NULL,conversation TEXT);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(uid);
CREATE TABLE IF NOT EXISTS cart(uid TEXT REFERENCES users,dish TEXT,qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 50),PRIMARY KEY(uid,dish));
CREATE TABLE IF NOT EXISTS previews(uid TEXT PRIMARY KEY REFERENCES users,hash TEXT UNIQUE,expires BIGINT,snapshot TEXT,stage INTEGER);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users,summary TEXT NOT NULL,created BIGINT,status TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS history ON orders(uid,created DESC);`;

function postgres(connection: string) {
  const url = new URL(connection);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname)
    throw Error("Expected a PostgreSQL URL");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    url.searchParams.set("sslmode", "verify-full");
  const pool = new Pool({
    connectionString: url.href,
    enableChannelBinding: true,
    max: 5,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 30000,
    query_timeout: 20000,
  });
  pool.on("error", () => console.error("Idle PostgreSQL connection closed."));
  return pool;
}

async function open() {
  const connection = process.env.DATABASE_URL?.trim();
  if (connection) {
    try {
      const pool = postgres(connection);
      await pool.query(schema);
      return { pool };
    } catch {
      // URL parsing and connection errors may contain credentials.
      throw Error(
        "PostgreSQL startup failed. Check DATABASE_URL, connectivity and table permissions.",
      );
    }
  }
  const path = process.env.DB_PATH || "storage/twiggy.sqlite";
  mkdirSync(dirname(path), { recursive: true });
  const sqlite = new DatabaseSync(path);
  sqlite.exec(
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;" +
      schema,
  );
  return { sqlite };
}
const { pool, sqlite } = await open();
export const database = pool ? "postgresql" : "sqlite";

// A transaction owns one pg client or the single SQLite connection until commit.
const context = new AsyncLocalStorage<PoolClient | "sqlite">();
let tail = Promise.resolve();
function exclusive<T>(fn: () => T | Promise<T>): Promise<T> {
  const next = tail.then(fn);
  tail = next.then(
    () => {},
    () => {},
  );
  return next;
}

async function query(
  sql: string,
  params: Value[],
  write: boolean,
): Promise<{ rows: Row[]; changes: number }> {
  const tx = context.getStore();
  if (sqlite) {
    const execute = () => {
      const statement = sqlite.prepare(sql);
      return write
        ? { rows: [], changes: Number(statement.run(...params).changes) }
        : { rows: statement.all(...params), changes: 0 };
    };
    return tx ? execute() : exclusive(execute);
  }
  const client = tx && tx !== "sqlite" ? tx : pool!;
  // All question marks in our fixed SQL statements are bind parameters.
  let i = 0;
  const result = await client.query(
    sql.replaceAll("?", () => "$" + ++i),
    params,
  );
  return { rows: result.rows, changes: result.rowCount ?? 0 };
}

export const db = {
  async get(sql: string, ...params: Value[]): Promise<Row | undefined> {
    return (await query(sql, params, false)).rows[0];
  },
  async all(sql: string, ...params: Value[]) {
    return (await query(sql, params, false)).rows;
  },
  async run(sql: string, ...params: Value[]) {
    return (await query(sql, params, true)).changes;
  },
};

export async function atomic<T>(
  uid: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  if (context.getStore()) throw Error("Nested transaction");
  if (sqlite) {
    return exclusive(async () => {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const result = await context.run("sqlite", fn);
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    });
  }
  const client = await pool!.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    // Lock before reading approval, cart or profile, including across processes.
    if (uid !== null)
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [uid]);
    const result = await context.run(client, fn);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
