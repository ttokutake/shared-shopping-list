import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SqlStorage } from "@cloudflare/workers-types";
import { expect, it } from "vitest";
import { Store } from "../server/list.ts";
import { nextRetry, PushQueue } from "../server/push.ts";
import { migrateSchema } from "../server/schema.ts";
import { allowed } from "../server/subscription.ts";
import { day, today, valid, visible } from "../src/model.ts";

const time = Date.parse("2026-12-01T14:59:59.999Z");
const add = {
  kind: "add",
  author: "A",
  id: crypto.randomUUID(),
  name: "りんご",
  due: "2026-12-01",
  issued: time,
} as const;
function setup() {
  const db = new DatabaseSync(":memory:");
  let scans = 0;
  const sql = {
    exec(query: string, ...args: (string | number | null)[]) {
      if (query.includes("min(bought)")) scans++;
      const rows = db.prepare(query).all(...args);
      return {
        one: () => rows[0],
        toArray: () => rows,
        rowsWritten: db.prepare("SELECT changes() AS n").get()?.n,
      };
    },
  };
  const storage = sql as unknown as SqlStorage;
  migrateSchema(storage, {
    get: () => undefined,
    put: () => {
      throw Error("Unexpected legacy profiles");
    },
  });
  const store = new Store(storage);
  return {
    store,
    scans: () => scans,
    db,
    sql: storage,
  };
}
it("JST midnight, impossible dates and malformed commands", () => {
  expect(today(time)).toBe(add.due);
  expect(valid(add, time)).toBe(true);
  expect(valid(add, time + 1)).toBe(false);
  expect(valid({ ...add, due: "2027-02-29" }, time)).toBe(false);
  expect(valid({ ...add, name: " " }, time)).toBe(false);
  expect(valid({ ...add, due: "2027-01-01" }, time + 600000)).toBe(false);
});
it("replays never restore a deleted item or overwrite undo", () => {
  const { store } = setup();
  const { id } = add;
  store.apply(add, time);
  store.apply({ ...add, author: "B" }, time);
  const buy = { kind: "buy", id, version: 0 } as const;
  store.apply(buy, time);
  store.apply(buy, time + 20);
  expect(store.next()).toBe(time);
  store.apply({ kind: "undo", id, version: 1 }, time + 40);
  store.apply(buy, time + 50);
  expect(store.read(time)).toMatchObject([
    { author: "A", bought: null, version: 2 },
  ]);
  store.apply({ kind: "delete", id, version: 2 }, time + 60);
  store.apply(add, time + 70);
  expect(store.read(time)).toEqual([]);
});
it("replays Quint's repurchase trace against SQLite, including physical expiry", () => {
  const dir = mkdtempSync(join(tmpdir(), "item-trace-"));
  const { store, db } = setup();
  try {
    const trace = join(dir, "item.itf.json");
    const cli = createRequire(import.meta.url).resolve(
      "@informalsystems/quint/dist/src/cli.js",
    );
    execFileSync(process.execPath, [
      cli,
      "test",
      "tests/spec/item.qnt",
      "--backend",
      "typescript",
      "--match",
      "repurchaseTest",
      "--out-itf",
      trace,
    ]);
    // ITF integers are encoded as { "#bigint": "..." }. These fit in JS.
    const { states } = JSON.parse(readFileSync(trace, "utf8"), (_, v) =>
      v?.["#bigint"] === undefined ? v : Number(v["#bigint"]),
    );
    expect(states.length).toBeGreaterThan(1);
    store.apply(add, time);
    for (const {
      event,
      now,
      bought,
      version,
      present,
      changed,
    } of states.slice(1)) {
      const at = time + now;
      store.clean(at, event.kind === "alarm");
      const applied =
        event.kind !== "alarm" &&
        store.apply({ kind: event.kind, id: add.id, version: event.seen }, at);
      expect(applied).toBe(changed);
      const purchase = bought === -1 ? null : time + bought;
      const expected = present ? [{ bought: purchase, version }] : [];
      expect(db.prepare("SELECT bought, version FROM items").all()).toEqual(
        expected,
      );
      expect(store.read(at)).toMatchObject(expected);
      expect(store.next()).toBe(present ? purchase : null);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("orders deadlines, hides exactly at 168h, and cleans only expired rows", () => {
  const { store, db } = setup();
  const other = { ...add, id: crypto.randomUUID(), due: "2026-12-03" };
  store.apply(other, time);
  store.apply(add, time);
  expect(store.read(time)[0].id).toBe(add.id);
  store.apply({ kind: "buy", id: add.id, version: 0 }, time);
  expect(store.read(time)[0].id).toBe(other.id);
  store.apply({ kind: "buy", id: other.id, version: 0 }, time + 100);
  store.clean(time + day);
  expect(store.read(time + day)).toHaveLength(2);
  const before = store.read(time + 7 * day - 1);
  expect(before).toHaveLength(2);
  expect(visible(before, time + 7 * day)).toEqual(store.read(time + 7 * day));
  store.clean(time + 7 * day);
  expect(db.prepare("SELECT * FROM items").all()).toHaveLength(1);
  expect(store.next()).toBe(time + 100);
  store.clean(time + 7 * day + 100);
  expect(store.next()).toBe(null);
});

it("allows explicit null only and keeps undated items in insertion order", () => {
  const { store } = setup();
  const a = { ...add, id: crypto.randomUUID(), due: null };
  const b = { ...a, id: crypto.randomUUID() };
  expect(valid(a, time)).toBe(true);
  expect(valid({ ...a, due: "" }, time)).toBe(false);
  expect(valid({ ...a, issued: time - 600000 }, time)).toBe(false);
  store.apply(a, time);
  store.apply(add, time);
  store.apply(b, time);
  const ids = () => store.read(time).map((i) => i.id);
  expect(ids()).toEqual([add.id, a.id, b.id]);
  store.apply({ kind: "buy", id: a.id, version: 0 }, time);
  expect(ids()).toEqual([add.id, b.id, a.id]);
  store.apply({ kind: "undo", id: a.id, version: 1 }, time);
  expect(ids()).toEqual([add.id, a.id, b.id]);
});

it("restricts HTTPS push paths to supported services", () => {
  for (const base of [
    "https://web.push.apple.com/",
    "https://fcm.googleapis.com/fcm/send/",
    "https://updates.push.services.mozilla.com/wpush/v2/",
  ]) {
    const endpoint = base + crypto.randomUUID();
    expect(allowed(endpoint)).toBe(true);
    for (const suffix of ["#", "?a", "/more", "\n", "%20"])
      expect(allowed(endpoint + suffix)).toBe(false);
  }
});
it("bounds pending deliveries and removes queued events on opt-out or expiry", () => {
  const { db, sql } = setup();
  const queue = new PushQueue(sql);
  const subscription = (id: number) => ({
    endpoint: `test-${id}`,
    keys: { auth: "mock", p256dh: "mock" },
    expirationTime: null,
  });
  const enable = (id: number) =>
    queue.register(
      { subscription: subscription(id), action: "enable" },
      "b",
      time,
    );
  for (let id = 0; id < 5; id++) expect(enable(id)).toBe("enabled");
  expect(enable(5)).toBe("limit");
  queue.enqueue("add", "a", time);
  const rows = () => db.prepare("SELECT 1 FROM deliveries").all().length;
  expect(rows()).toBe(0);
  for (let i = 0; i < 21; i++) queue.enqueue("add", "b", time + i);
  expect(rows()).toBe(100);
  queue.register(
    { subscription: subscription(0), action: "disable" },
    "b",
    time + 20,
  );
  expect(rows()).toBe(80);
  queue.clean(time + 300020);
  expect(rows()).toBe(0);
  expect(queue.next()).toBe(time + 90 * day);
  queue.clean(time + 90 * day);
  expect(queue.next()).toBeNull();
});

it("supports optional plain text messages up to 200 characters", () => {
  const { store } = setup();
  for (const message of [null, 0, [], {}, false, "あ".repeat(201)])
    expect(valid({ ...add, message } as typeof add, time)).toBe(false);
  for (const message of ["", "あ".repeat(200)])
    expect(valid({ ...add, message }, time)).toBe(true);
  store.apply({ ...add, message: "  特売なら2本\n<em>牛乳</em>  " }, time);
  store.apply({ ...add, message: "別の値" }, time);
  expect(store.read(time)[0].message).toBe("特売なら2本\n<em>牛乳</em>");
});

it("expires retries after four attempts and keeps shopping usable during failures", async () => {
  const { sql, db, store } = setup();
  const queue = new PushQueue(sql);
  const now = Date.now();
  const endpoint = `https://web.push.apple.com/${crypto.randomUUID()}`;
  queue.register(
    {
      action: "enable",
      subscription: {
        endpoint,
        keys: { auth: "synthetic", p256dh: "synthetic" },
        expirationTime: null,
      },
    },
    "b",
    now,
  );
  queue.enqueue("buy", "b", now);
  let tries = 0;
  for (let i = 0; i < 5; i++) {
    const due = queue.next();
    await queue.drain(
      {
        publicKey: "test",
        encode: async () => ({}),
        request: async () => {
          tries++;
          if (tries === 1) throw Error("offline");
          return new Response(null, { status: tries === 2 ? 429 : 503 });
        },
      },
      Math.min(due ?? now, now + 299999),
    );
    if (!i) store.apply(add, time);
  }
  expect(tries).toBe(4);
  expect(db.prepare("SELECT count(*) AS n FROM deliveries").get()?.n).toBe(0);
  expect(store.read(time)).toHaveLength(1);
});

it("keeps only retry identifiers until the ten-minute boundary", () => {
  const { store, db } = setup();
  store.apply(add, time);
  store.apply({ kind: "delete", id: add.id, version: 0 }, time + 1);
  expect(db.prepare("SELECT * FROM items").all()).toEqual([]);
  store.clean(time + 599999);
  expect(db.prepare("SELECT * FROM additions").all()).toEqual([
    { id: add.id, until: time + 600000 },
  ]);
  store.clean(time + 600000);
  expect(db.prepare("SELECT * FROM additions").all()).toEqual([]);
});

it("sweeps idle retry IDs with the next read without scheduling a dedicated alarm", () => {
  const { store, db } = setup();
  for (let i = 0; i < 20; i++) {
    const id = crypto.randomUUID();
    store.apply({ ...add, id }, time);
    store.apply({ kind: "delete", id, version: 0 }, time);
  }
  const rows = () => db.prepare("SELECT count(*) AS n FROM additions").get()?.n;
  store.read(time + 599999);
  expect(rows()).toBe(20);
  expect(store.next()).toBeNull();
  store.read(time + 600000);
  expect(rows()).toBe(0);
});

it("an earlier browser expiration shortens the device lifetime and cascades deliveries", () => {
  const { sql, db } = setup();
  const queue = new PushQueue(sql);
  const subscription = {
    endpoint: "test-device",
    keys: { auth: "a", p256dh: "p" },
    expirationTime: null,
  };
  queue.register({ action: "enable", subscription }, "A", time);
  queue.enqueue("add", "A", time);
  queue.register(
    {
      action: "status",
      subscription: { ...subscription, expirationTime: time + 50 },
    },
    "A",
    time,
  );
  expect(queue.next()).toBe(time + 50);
  queue.clean(time + 50);
  expect(queue.next()).toBeNull();
  expect(db.prepare("SELECT * FROM deliveries").all()).toHaveLength(0);
});

it("a late 410 cannot delete a subscription re-enabled during delivery", async () => {
  const { sql, db } = setup();
  const queue = new PushQueue(sql);
  const subscription = {
    endpoint: `https://web.push.apple.com/${crypto.randomUUID()}`,
    keys: { auth: "a", p256dh: "p" },
    expirationTime: null,
  };
  const now = Date.now();
  queue.register({ action: "enable", subscription }, "A", now);
  queue.enqueue("buy", "A", now);
  await queue.drain(
    {
      publicKey: "mock",
      encode: async () => ({}),
      request: async () => {
        queue.register({ action: "disable", subscription }, "A", now + 110);
        queue.register({ action: "enable", subscription }, "A", now + 120);
        return new Response(null, { status: 410 });
      },
    },
    now + 100,
  );
  expect(db.prepare("SELECT count(*) n FROM devices").get()?.n).toBe(1);
  expect(db.prepare("SELECT count(*) n FROM deliveries").get()?.n).toBe(0);
});

it("checks device expiry again after encoding", async () => {
  const { sql, db } = setup();
  const queue = new PushQueue(sql);
  const subscription = {
    endpoint: `https://web.push.apple.com/${crypto.randomUUID()}`,
    keys: { auth: "a", p256dh: "p" },
    expirationTime: null,
  };
  const now = Date.now();
  queue.register({ action: "enable", subscription }, "A", now);
  queue.enqueue("add", "A", now);
  let requests = 0;
  await queue.drain(
    {
      publicKey: "mock",
      encode: async () => {
        db.prepare("UPDATE devices SET until=?").run(now);
        return {};
      },
      request: async () => {
        requests++;
        return new Response(null, { status: 201 });
      },
    },
    now + 100,
  );
  expect(requests).toBe(0);
  queue.clean(now + 100);
  expect(queue.next()).toBeNull();
});

it("reuses the purchase deadline across polls and invalidates it on changes", () => {
  const { store, scans } = setup();
  store.apply(add, time);
  const oldest = () => {
    for (let i = 0; i < 60; i++) store.next();
    return store.next();
  };
  expect(oldest()).toBeNull();
  expect(scans()).toBe(1);
  store.apply({ kind: "buy", version: 0, id: add.id }, time);
  expect(oldest()).toBe(time);
  expect(scans()).toBe(2);
  store.apply({ kind: "undo", version: 1, id: add.id }, time + 1);
  expect(oldest()).toBeNull();
  expect(scans()).toBe(3);
});

it("retries only transient failures within the delivery window", () => {
  const end = time + 300000;
  for (const status of [408, 429, 503]) {
    expect(
      [0, 1, 2, 3].map((attempt) => nextRetry(status, attempt, time, end)),
    ).toEqual([time + 5000, time + 30000, time + 120000, undefined]);
    expect(nextRetry(status, 2, end - 1, end)).toBe(end);
    expect(nextRetry(status, 0, end, end)).toBeUndefined();
  }
  for (const status of [201, 400, 404, 410])
    expect(nextRetry(status, 0, time, end)).toBeUndefined();
});
