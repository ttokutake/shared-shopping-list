import { DatabaseSync } from "node:sqlite";
import type { SqlStorage } from "@cloudflare/workers-types";
import { expect, it } from "vitest";
import { Store } from "../server/list.ts";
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
  return { store: new Store(sql as unknown as SqlStorage), db };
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
it("orders deadlines, hides exactly at 24h, and cleans only expired rows", () => {
  const { store, db } = setup();
  const other = { ...add, id: crypto.randomUUID(), due: "2026-12-03" };
  store.apply(other, "B", time);
  store.apply(add, "A", time);
  expect(store.read(time)[0].id).toBe(add.id);
  store.apply({ kind: "buy", id: add.id, version: 0 }, "A", time);
  expect(store.read(time)[0].id).toBe(other.id);
  store.apply({ kind: "buy", id: other.id, version: 0 }, "A", time + 100);
  const before = store.read(time + day - 1);
  expect(before).toHaveLength(2);
  expect(visible(before, time + day)).toEqual(store.read(time + day));
  store.clean(time + day);
  expect(db.prepare("SELECT * FROM items").all()).toHaveLength(1);
  expect(store.next()).toBe(time + 100);
  store.clean(time + day + 100);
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
