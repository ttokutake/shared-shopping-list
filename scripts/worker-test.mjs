import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { receiver } from "./receiver.mjs";
import { localRuntime, members, testVapid } from "./runtime.mjs";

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
      for (const url of [
        origin,
        api,
        ...[
          "/api/push",
          "/sw.js",
          "/manifest.webmanifest",
          "/icon-192.png",
          "/icon-512.png",
          "/apple-touch-icon.png",
        ].map((path) => origin + path),
      ]) {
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
      deadline - 7 * 86400000,
      id,
    );
    const second = crypto.randomUUID();
    await send({ ...add, id: second, name: "パン" });
    const snapshot = await send({ kind: "buy", id: second, version: 0 });
    assert.equal(snapshot.items.length, 2);
    // Simulate a previously scheduled one-day alarm. The persisted purchase
    // is only a day old when it fires. A different row expires shortly after.
    const saved = deadline - 86400000;
    await sql.exec("UPDATE items SET bought=? WHERE id=?", saved, id);
    await sql.exec(
      "UPDATE items SET bought=? WHERE id=?",
      deadline + 2000 - 7 * 86400000,
      second,
    );
    await sql.exec("INSERT INTO additions VALUES ('alarm-probe',?)", deadline);
    const read = () => sql.exec("SELECT id FROM items");
    assert.equal((await read()).length, 2);
    await delay(Math.max(0, deadline - Date.now()));
    const probe = () =>
      sql.exec("SELECT 1 FROM additions WHERE id='alarm-probe'");
    for (let i = 0; i < 40 && (await probe()).length; i++) await delay(50);
    assert.deepEqual(await probe(), []);
    assert.deepEqual(
      await sql.exec("SELECT bought FROM items WHERE id=?", id),
      [{ bought: saved }],
    );
    assert.equal((await read()).length, 2);
    for (let i = 0; i < 40 && (await read()).length === 2; i++)
      await delay(125);
    assert.deepEqual(await read(), [{ id }]);
    await send({ kind: "undo", id, version: 1 });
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
      "INSERT INTO items(rowid,id,name,due,author,bought,version) SELECT rowid,id,name,due,author,bought,version FROM seed",
    );
    await sql.exec("DROP TABLE seed");
    await mf.unsafeEvictDurableObject(...target);
    assert.deepEqual(await send(), previous);
    const upgraded = await mf.unsafeGetDurableObjectStorage(...target);
    assert.deepEqual(await upgraded.exec(itemRows), saved);
    assert.deepEqual(await upgraded.exec(retryRows), retries);
    assert.deepEqual(await send(removed), previous);
    await upgraded.exec("ALTER TABLE items DROP COLUMN message");
    await mf.unsafeEvictDurableObject(...target);
    assert.deepEqual(await send(), previous);
    const extra = { ...add("パン", null), message: "特売なら2本" };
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

test("authenticated manifest, PNGs and push script are private and never cached", async () => {
  const mf = localRuntime({ identity: members[0] });
  try {
    const read = async (path, type) => {
      const r = await mf.dispatchFetch(origin + path);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("cache-control"), "private, no-store");
      assert.equal(r.headers.get("content-type").split(";")[0], type);
      return r;
    };
    const manifest = await (
      await read("/manifest.webmanifest", "application/manifest+json")
    ).json();
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    for (const { src, sizes } of [
      ...manifest.icons,
      { src: "/apple-touch-icon.png", sizes: "180x180" },
    ]) {
      const bytes = Buffer.from(
        await (await read(src, "image/png")).arrayBuffer(),
      );
      assert.equal(bytes.toString("ascii", 1, 4), "PNG");
      assert.equal(
        `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`,
        sizes,
      );
    }
    const sw = await (await read("/sw.js", "text/javascript")).text();
    assert.doesNotMatch(sw, /caches\.|addEventListener\("fetch"/);
    assert.equal(
      (await (await mf.dispatchFetch(api)).json()).pushKey,
      undefined,
    );
  } finally {
    await mf.dispose();
  }
});

test("real DO only queues committed changes for partner devices and cleans expired subscriptions", async () => {
  const vapid = testVapid();
  const partner = receiver();
  const mf = pairedTest(vapid);
  try {
    const post = async (user, path, body, status = 200) => {
      const r = await mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: { ...headers, "x-test-user": user },
        body: JSON.stringify({
          owner: members[user === "a" ? 0 : 1].name,
          ...body,
        }),
      });
      assert.equal(r.status, status);
      assert.equal(r.headers.get("cache-control"), "private, no-store");
      const raw = await r.text();
      assert.doesNotMatch(raw, /endpoint|p256dh|https:|@example/);
      return raw ? JSON.parse(raw) : null;
    };
    const device = (prefix = "ok") => ({
      endpoint: `https://web.push.apple.com/${prefix}-${crypto.randomUUID()}`,
      expirationTime: null,
      keys: partner.keys,
    });
    const a = { ...device(), keys: receiver().keys },
      b = device();
    const push = (who, subscription, action = "enable", status = 200) =>
      post(who, "/api/push", { action, subscription }, status);
    await post(
      "a",
      "/api/push",
      { action: "enable", subscription: a, owner: members[1].name },
      403,
    );
    await push("a", { ...a, keys: { ...a.keys, auth: "bad" } }, "enable", 400);
    await push(
      "a",
      {
        ...a,
        keys: { ...a.keys, p256dh: Buffer.alloc(65, 4).toString("base64url") },
      },
      "enable",
      400,
    );
    for (const endpoint of [
      "http://web.push.apple.com/",
      "https://web.push.apple.com:444/",
      "https://web.push.apple.com.evil.invalid/",
      "https://user@web.push.apple.com/",
      "https://127.0.0.1/",
      "https://web.push.apple.com/../",
      "https://web.push.apple.com/1234567890abcdefgh?",
      "https://web.push.apple.com/%2e/",
    ])
      await push(
        "a",
        { ...a, endpoint: endpoint + crypto.randomUUID() },
        "enable",
        400,
      );
    assert.deepEqual(await push("a", a), { enabled: true });
    assert.deepEqual(await push("b", b), { enabled: true });
    await push("b", a, "enable", 409);
    await push("b", a, "disable", 409);
    await push("b", b);
    const db = await mf.unsafeGetDurableObjectStorage(
      "shared-shopping-list",
      "ShoppingList",
      { name: "household" },
    );
    const add = {
      kind: "add",
      id: crypto.randomUUID(),
      name: "非公開テスト",
      message: "通知に載せない",
      due: null,
      issued: Date.now(),
    };
    const change = (kind, version) => ({ id: add.id, kind, version });
    const send = (c) => post("a", "/api/list", c);
    for (const c of [
      add,
      change("buy", 0),
      change("undo", 1),
      change("delete", 2),
      add,
    ])
      await Promise.all([send(c), send(c)]);
    const waitFor = async (n) => {
      for (let i = 0; i < 100; i++) {
        if (
          (await db.exec("SELECT name FROM sqlite_master WHERE name='sent'"))
            .length &&
          (await db.exec("SELECT * FROM sent")).length >= n
        )
          return;
        await delay(100);
      }
      assert.fail("mock delivery timed out");
    };
    await waitFor(3);
    const sent = async () =>
      (await db.exec("SELECT * FROM sent ORDER BY rowid")).map((r) =>
        partner.read(r, vapid, "https://web.push.apple.com"),
      );
    const log = await sent();
    assert.deepEqual(log.map((r) => r.kind).sort(), ["add", "buy", "delete"]);
    for (const row of log)
      assert.deepEqual(Object.keys(row).sort(), ["id", "kind", "status"]);
    assert.equal(new Set(log.map((r) => r.id)).size, 3);
    assert.deepEqual(await push("b", b, "disable"), { enabled: false });
    await push("b", device("retry"));
    await push("b", device("gone"));
    await push("b", device("missing"));
    const extra = { ...add, id: crypto.randomUUID(), issued: Date.now() };
    await send(extra);
    await waitFor(7);
    const attempts = (await sent()).slice(3);
    assert.deepEqual(
      attempts.map((x) => x.status).sort(),
      [201, 404, 410, 503],
    );
    assert.equal(new Set(attempts.map((x) => x.id)).size, 1);
    assert.equal((await db.exec("SELECT 1 FROM devices")).length, 2);
    assert.deepEqual(await db.exec("SELECT 1 FROM deliveries"), []);
    await send({ kind: "buy", id: extra.id, version: 0 });
    await waitFor(8);
    await db.exec(
      "UPDATE items SET bought=? WHERE id=?",
      Date.now() - 7 * 86400000,
      extra.id,
    );
    await send({ kind: "delete", id: extra.id, version: 1 });
    assert.deepEqual(await db.exec("SELECT 1 FROM deliveries"), []);
    assert.equal((await sent()).length, 8);
  } finally {
    await mf.dispose();
  }
});

function pairedTest(vapid) {
  return localRuntime({
    vapid,
    mockPush: true,
    entry: `
 import worker from "./worker.js";
 export {ShoppingList} from "./mock.js";
 export default {fetch(req,env){
   const email=req.headers.get("x-test-user")+"@example.invalid";
   return worker.fetch(req,env,{access:{aud:"local",getIdentity:async()=>({email})}});
 }};`,
  });
}

test("workerd fails closed for mismatched VAPID keys while the list remains available", async () => {
  const vapid = {
    ...testVapid(),
    VAPID_PUBLIC_KEY: testVapid().VAPID_PUBLIC_KEY,
  };
  const mf = pairedTest(vapid);
  try {
    const user = { "x-test-user": "a" };
    const res = await mf.dispatchFetch(api, { headers: user });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).pushKey, undefined);
    const input = {
      owner: members[0].name,
      action: "enable",
      subscription: {
        endpoint: `https://web.push.apple.com/${crypto.randomUUID()}`,
        keys: receiver().keys,
        expirationTime: null,
      },
    };
    const call = async (h) =>
      mf.dispatchFetch(`${origin}/api/push`, {
        headers: { ...headers, ...h },
        method: "POST",
        body: JSON.stringify(input),
      });
    assert.equal((await call(user)).status, 503);
    assert.equal(
      (await call({ ...user, origin: "https://wrong.invalid" })).status,
      403,
    );
    assert.equal((await call({ "x-test-user": "unknown" })).status, 403);
    assert.equal((await call(forged)).status, 403);
  } finally {
    await mf.dispose();
  }
});

test("FCM and Mozilla each receive one verifiable ciphertext for the other user's action", async () => {
  const vapid = testVapid(),
    mf = pairedTest(vapid);
  try {
    const post = async (user, path, fields, expected = 200) => {
      const response = await mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: { ...headers, "x-test-user": user },
        body: JSON.stringify({
          owner: members[user === "a" ? 0 : 1].name,
          ...fields,
        }),
      });
      assert.equal(response.status, expected);
      if (response.ok) return response.json();
    };
    const fcm = receiver(),
      moz = receiver();
    const devices = [
      {
        endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
        keys: fcm.keys,
        expirationTime: null,
      },
      {
        endpoint: `https://updates.push.services.mozilla.com/wpush/v2/${crypto.randomUUID()}`,
        keys: moz.keys,
        expirationTime: null,
      },
    ];
    await post(
      "a",
      "/api/push",
      {
        action: "enable",
        subscription: { ...devices[0], expirationTime: Date.now() - 1 },
      },
      400,
    );
    for (const subscription of devices) {
      const res = await post("a", "/api/push", {
        action: "enable",
        subscription,
      });
      assert.deepEqual(res, { enabled: true });
    }
    const add = {
      kind: "add",
      id: crypto.randomUUID(),
      name: "秘密の品名",
      message: "秘密の補足",
      issued: Date.now(),
      due: null,
    };
    await post("a", "/api/list", add);
    const purchase = { kind: "buy", version: 0, id: add.id };
    await Promise.all([
      post("b", "/api/list", purchase),
      post("b", "/api/list", purchase),
    ]);
    const db = await mf.unsafeGetDurableObjectStorage(
      "shared-shopping-list",
      "ShoppingList",
      { name: "household" },
    );
    for (let n = 0; n < 60; n++) {
      if (!(await db.exec("SELECT 1 FROM deliveries")).length) break;
      await delay(100);
    }
    const delivered = await db.exec("SELECT * FROM sent ORDER BY rowid");
    assert.equal(delivered.length, 2);
    const [one, two] = delivered.map((row) => {
      const token = JSON.parse(row.headers).Authorization.split(".")[1];
      const aud = JSON.parse(Buffer.from(token, "base64url")).aud;
      return aud === "https://fcm.googleapis.com"
        ? fcm.read(row, vapid, "https://fcm.googleapis.com")
        : moz.read(row, vapid, "https://updates.push.services.mozilla.com");
    });
    assert.equal(one.kind, "buy");
    assert.deepEqual(two, one);
    assert.ok(
      !Buffer.from(delivered[0].payload).equals(
        Buffer.from(delivered[1].payload),
      ),
    );
    assert.equal((await db.exec("SELECT 1 FROM devices")).length, 2);
  } finally {
    await mf.dispose();
  }
});
