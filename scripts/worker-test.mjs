import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { localRuntime, members } from "./runtime.mjs";

const origin = "https://shopping.example.invalid";
const api = `${origin}/api/list`;
const headers = { "content-type": "application/json", origin };
const forged = {
  "cf-access-jwt-assertion": "forged",
  "cf-access-authenticated-user-email": members[0].email,
};
test("direct bundle refuses forged credentials, unknown members and invalid configuration", async () => {
  for (const options of [
    {},
    { identity: { email: "other@example.invalid" } },
    { identity: members[0], household: [members[0]] },
  ]) {
    const mf = localRuntime(options);
    try {
      for (const url of [origin, api]) {
        const res = await mf.dispatchFetch(url, { headers: forged });
        assert.equal(res.status, 403);
        assert.equal(await res.text(), "");
      }
    } finally {
      await mf.dispose();
    }
  }
});
test("workerd schedules the next real alarm, then physically deletes without HTTP traffic", async () => {
  const mf = localRuntime({ identity: members[0] });
  try {
    const send = async (change) => {
      const response = await mf.dispatchFetch(
        api,
        change
          ? {
              method: "POST",
              headers,
              body: JSON.stringify({ ...change, owner: members[0].name }),
            }
          : {},
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const page = await mf.dispatchFetch(origin);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<title>共有買い物リスト<\/title>/);
    for (const [, path] of html.matchAll(/"(\/assets\/[^"]+)"/g)) {
      const res = await mf.dispatchFetch(origin + path);
      assert.equal(res.status, 200);
      assert.ok((await res.text()).length > 0);
    }
    const { now } = await send();
    const id = crypto.randomUUID();
    const add = {
      kind: "add",
      id,
      issued: now,
      due: "2099-12-31",
      name: "りんご",
    };
    await send(add);
    const { items } = await send({ kind: "buy", id, version: 0 });
    assert.ok(items[0].bought >= now);
    const sql = await mf.unsafeGetDurableObjectStorage(
      "shared-shopping-list",
      "ShoppingList",
      { name: "household" },
    );
    // Move only the synthetic purchase close to expiry. Leave the runtime clock intact.
    const deadline = Date.now() + 1800;
    await sql.exec(
      "UPDATE items SET bought=? WHERE id=?",
      deadline - 86400000,
      id,
    );
    const second = crypto.randomUUID();
    await send({ ...add, id: second, name: "パン" });
    const snapshot = await send({ kind: "buy", id: second, version: 0 });
    assert.equal(snapshot.items.length, 2);
    const read = () => sql.exec("SELECT id FROM items");
    assert.equal((await read()).length, 2);
    await delay(Math.max(0, deadline - Date.now()));
    for (let i = 0; i < 40 && (await read()).length === 2; i++)
      await delay(125);
    assert.deepEqual(await read(), [{ id: second }]);
    await send({ kind: "undo", id: second, version: 1 });
    assert.equal((await send()).items[0].bought, null);
  } finally {
    await mf.dispose();
  }
});

test("a second identity sees persisted SQLite data after restarting workerd", async () => {
  await mkdir("test-results", { recursive: true });
  const persist = await mkdtemp(resolve("test-results/store-"));
  const id = crypto.randomUUID();
  const first = localRuntime({ identity: members[0], persist });
  try {
    const response = await first.dispatchFetch(api, {
      method: "POST",
      headers,
      body: JSON.stringify({
        kind: "add",
        owner: members[0].name,
        id,
        issued: Date.now(),
        name: "たまご",
        due: "2099-12-31",
      }),
    });
    assert.equal(response.status, 200);
    await response.json();
  } finally {
    await first.dispose();
  }
  const second = localRuntime({ identity: members[1], persist });
  try {
    const response = await second.dispatchFetch(api);
    const { items, viewer } = await response.json();
    assert.equal(viewer, members[1].name);
    assert.equal(items[0].id, id);
    assert.equal(items[0].author, members[0].name);
  } finally {
    await second.dispose();
  }
});

test("legacy required dates migrate on DO restart without losing rows or retry records", async () => {
  const mf = localRuntime({ identity: members[0] });
  try {
    const target = [
      "shared-shopping-list",
      "ShoppingList",
      { name: "household" },
    ];
    const send = async (change) => {
      const res = await mf.dispatchFetch(
        api,
        change
          ? {
              method: "POST",
              headers,
              body: JSON.stringify({ ...change, owner: members[0].name }),
            }
          : {},
      );
      assert.equal(res.status, 200);
      return (await res.json()).items;
    };
    const add = (name, due) => ({
      kind: "add",
      id: crypto.randomUUID(),
      name,
      due,
      issued: Date.now(),
    });
    const milk = add("牛乳", "2099-01-01"),
      rice = add("米", "2099-01-02"),
      removed = add("卵", "2099-01-03");
    await send(removed);
    await send(milk);
    await send(rice);
    await send({ kind: "delete", id: removed.id, version: 0 });
    const previous = await send({ kind: "buy", id: milk.id, version: 0 });
    const sql = await mf.unsafeGetDurableObjectStorage(...target);
    const retryRows = "SELECT * FROM additions ORDER BY id";
    const itemRows = "SELECT rowid,* FROM items ORDER BY rowid";
    const retries = await sql.exec(retryRows);
    const saved = await sql.exec(itemRows);
    // Reproduce the stricter schema in this isolated test database.
    await sql.exec("ALTER TABLE items RENAME TO seed");
    await sql.exec(
      "CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT, due TEXT NOT NULL, author TEXT, bought INTEGER, version INTEGER DEFAULT 0)",
    );
    await sql.exec(
      "INSERT INTO items(rowid,id,name,due,author,bought,version) SELECT rowid,* FROM seed",
    );
    await sql.exec("DROP TABLE seed");
    await mf.unsafeEvictDurableObject(...target);
    assert.deepEqual(await send(), previous);
    const upgraded = await mf.unsafeGetDurableObjectStorage(...target);
    assert.deepEqual(await upgraded.exec(itemRows), saved);
    assert.deepEqual(await upgraded.exec(retryRows), retries);
    assert.deepEqual(await send(removed), previous);
    const extra = add("パン", null);
    const result = await send(extra);
    assert.deepEqual(
      result.map((row) => row.id),
      [rice.id, extra.id, milk.id],
    );
    assert.equal(result[1].due, null);
    await mf.unsafeEvictDurableObject(...target);
    assert.deepEqual(await send(), result);
  } finally {
    await mf.dispose();
  }
});
