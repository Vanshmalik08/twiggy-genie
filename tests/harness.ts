import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "pg";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

// Never inherit the developer's DATABASE_URL or DB_PATH.
export async function testStore(persistent = false) {
  const connection = process.env.TEST_DATABASE_URL;
  if (!connection) {
    const dir = persistent ? await mkdtemp(join(tmpdir(), "twiggy-")) : null;
    return {
      env: {
        DATABASE_URL: "",
        DB_PATH: dir ? join(dir, "test.sqlite") : ":memory:",
      },
      close: async () => {
        if (dir) await rm(dir, { recursive: true, force: true });
      },
    };
  }
  const url = new URL(connection);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.search)
    throw Error(
      "Use a dedicated local TEST_DATABASE_URL without query parameters.",
    );
  const client = new Client({ connectionString: connection });
  await client.connect();
  const schema = "test_" + randomBytes(12).toString("hex");
  await client.query("CREATE SCHEMA " + schema);
  url.searchParams.set("options", "-c search_path=" + schema);
  return {
    env: { DATABASE_URL: url.href, DB_PATH: ":memory:" },
    close: async () => {
      try {
        await client.query("DROP SCHEMA " + schema + " CASCADE");
      } finally {
        await client.end();
      }
    },
  };
}

export async function setup(
  port: number,
  provider?: { url: string; key: string; model: string },
  render = false,
  shared?: Awaited<ReturnType<typeof testStore>>,
) {
  const url = "http://127.0.0.1:" + port;
  const store = shared ?? (await testStore());
  const server = spawn(process.execPath, ["src/server.ts"], {
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: String(port),
      RENDER: String(render),
      ...store.env,
      STEP_SECONDS: "1",
      CONFIRM_SECONDS: port === 3191 ? "2" : "60",
      LLM_API_KEY: provider?.key ?? "",
      LLM_MODEL: provider?.model,
      LLM_URL: provider?.url,
      LLM_REQUESTS_PER_MINUTE: "25",
    },
  });
  const kill = () => server.kill();
  process.on("exit", kill);
  const stop = async () => {
    process.off("exit", kill);
    if (server.exitCode === null && !server.signalCode) {
      const exited = once(server, "exit");
      kill();
      await exited;
    }
    if (!shared) await store.close();
  };
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null || server.signalCode || i === 119) {
      await stop();
      throw Error("Test server failed to start.");
    }
    if (
      await fetch(url + "/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await wait(100);
  }
  const http = (
    route: string,
    token = "",
    body?: unknown,
    method = body ? "POST" : "GET",
  ) =>
    fetch(url + route, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
    });
  async function api(
    route: string,
    token = "",
    body?: unknown,
    method?: string,
  ) {
    const response = await http(route, token, body, method);
    if (!response.ok)
      throw Error(
        route + " " + response.status + " " + (await response.text()),
      );
    return response.json();
  }
  async function chat(token: string, text: string) {
    const r = await http("/api/chat", token, { text });
    if (!r.ok) throw Error("Chat " + r.status);
    const parts = (await r.text())
      .trim()
      .split("\n\n")
      .map((s) => {
        const [event, data] = s.split("\n");
        return { type: event.slice(7), value: JSON.parse(data.slice(6)) };
      });
    const get = (name: string) =>
      parts.filter((p) => p.type === name).map((p) => p.value);
    if (get("error").length || !get("done").length)
      throw Error("Incomplete stream");
    return {
      text: get("text").join(""),
      tools: get("tool"),
      planner: get("planner")[0],
      cart: get("done")[0],
      preview: get("preview")[0],
      order: get("order")[0],
      choices: get("choices")[0],
    };
  }
  const token = async (p = {}) =>
    (
      await api("/api/eval/token", "", {
        city: "Bengaluru",
        diet: "veg",
        allergens: [],
        budget: 500,
        ...p,
      })
    ).token as string;
  return { url, stop, http, api, chat, token };
}
