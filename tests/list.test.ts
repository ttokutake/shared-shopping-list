import { DatabaseSync } from "node:sqlite";
import type { SqlStorage } from "@cloudflare/workers-types";
import { expect, it } from "vitest";
import { Store } from "../server/list.ts";
import { allowed, PushQueue } from "../server/push.ts";
import { day, today, valid, visible } from "../src/model.ts";

const time = Date.parse("2026-12-01T14:59:59.999Z");
const add = {
  kind: "add",
  id: crypto.randomUUID(),
  name: "りんご",
  due: "2026-12-01",
  issued: time,
} as const;
function setup() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...args: (string | number | null)[]) {
      const rows = db.prepare(query).all(...args);
      return {
        one: () => rows[0],
        toArray: () => rows,
        rowsWritten: db.prepare("SELECT changes() AS n").get()?.n,
      };
    },
  };
  const store = new Store(sql as unknown as SqlStorage);
  store.profiles.save("A", "a", { name: "A", revision: 0 });
  store.profiles.save("B", "b", { name: "B", revision: 0 });
  return {
    store,
    db,
    sql: sql as unknown as SqlStorage,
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
  store.apply(add, "A", time);
  store.apply(add, "B", time);
  const buy = { kind: "buy", id, version: 0 } as const;
  store.apply(buy, "B", time);
  store.apply(buy, "B", time + 20);
  expect(store.next()).toBe(time);
  store.apply({ kind: "undo", id, version: 1 }, "A", time + 40);
  store.apply(buy, "A", time + 50);
  expect(store.read(time)).toMatchObject([
    { author: "A", bought: null, version: 2 },
  ]);
  store.apply({ kind: "delete", id, version: 2 }, "A", time + 60);
  store.apply(add, "A", time + 70);
  expect(store.read(time)).toEqual([]);
});
it("orders deadlines, hides exactly at 168h, and cleans only expired rows", () => {
  const { store, db } = setup();
  const other = { ...add, id: crypto.randomUUID(), due: "2026-12-03" };
  store.apply(other, "B", time);
  store.apply(add, "A", time);
  expect(store.read(time)[0].id).toBe(add.id);
  store.apply({ kind: "buy", id: add.id, version: 0 }, "A", time);
  expect(store.read(time)[0].id).toBe(other.id);
  store.apply({ kind: "buy", id: other.id, version: 0 }, "A", time + 100);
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
  store.apply(a, "A", time);
  store.apply(add, "A", time);
  store.apply(b, "B", time);
  const ids = () => store.read(time).map((i) => i.id);
  expect(ids()).toEqual([add.id, a.id, b.id]);
  store.apply({ kind: "buy", id: a.id, version: 0 }, "B", time);
  expect(ids()).toEqual([add.id, b.id, a.id]);
  store.apply({ kind: "undo", id: a.id, version: 1 }, "B", time);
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
  for (let id = 0; id < 5; id++) expect(enable(id).status).toBe(200);
  expect(enable(5).status).toBe(429);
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
  store.apply({ ...add, message: "  特売なら2本\n<em>牛乳</em>  " }, "A", time);
  store.apply({ ...add, message: "別の値" }, "B", time);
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
    if (!i) store.apply(add, "a", time);
  }
  expect(tries).toBe(4);
  expect(db.prepare("SELECT count(*) AS n FROM deliveries").get()?.n).toBe(0);
  expect(store.read(time)).toHaveLength(1);
});
