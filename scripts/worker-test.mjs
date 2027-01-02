import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { receiver } from "./receiver.mjs";
import { localRuntime, members, testVapid } from "./runtime.mjs";

const origin = "https://shopping.example.invalid";
const api = `${origin}/api/list`;
const headers = { "content-type": "application/json", origin };
const profile = `${origin}/api/profile`;
const userHeaders = (user) =>
  user ? { ...headers, "x-test-user": user } : headers;
async function ownerOf(mf, user) {
  const response = await mf.dispatchFetch(api, { headers: userHeaders(user) });
  assert.equal(response.status, 200);
  return (await response.json()).owner;
}
async function pair(mf) {
  return { a: await ownerOf(mf, "a"), b: await ownerOf(mf, "b") };
}
test("production AUD pin accepts only the authenticated app and both approved identities", async () => {
  const aud = "d".repeat(64);
  const audience = `sha256:${createHash("sha256").update(aud).digest("hex")}`;
  for (const [authenticatedAudience, identity, status] of [
    [aud, members[0], 200],
    [aud, members[1], 200],
    ["e".repeat(64), members[0], 403],
    [audience, members[0], 403],
    [aud, { ...members[0], email: "other@example.invalid" }, 403],
  ]) {
    const mf = localRuntime({ audience, authenticatedAudience, identity });
    try {
      for (const url of [origin, api, "/sw.js", "/manifest.webmanifest"].map(
        (u) => new URL(u, origin),
      )) {
        const response = await mf.dispatchFetch(url.href);
        assert.equal(response.status, status);
        assert.equal(
          response.headers.get("cache-control"),
          "private, no-store",
        );
      }
    } finally {
      await mf.dispose();
    }
  }
});
const forged = {
  "If-None-Match": "*",
  "cf-access-jwt-assertion": "forged",
  "cf-access-authenticated-user-email": members[0].email,
};
test("direct bundle refuses forged credentials, missing user identifiers and invalid audience", async () => {
  for (const options of [
    {},
    { identity: { email: "other@example.invalid" } },
    { identity: members[0], audience: "wrong" },
    { identity: { ...members[0], user_uuid: "bad" } },
    { identity: { ...members[0], email: "" } },
    { identity: { ...members[0], email: "c@example.invalid" } },
    ...[
      null,
      "",
      "not JSON",
      "{}",
      "null",
      "[]",
      JSON.stringify([members[0].email]),
      ...[
        false,
        {},
        null,
        "bad",
        " ",
        "x@",
        "@example.invalid",
        "b@bad..invalid",
        "a@EXAMPLE.INVALID",
        "*@example.invalid",
        " b@example.invalid",
        "b@example.invalid\n",
      ].map((x) => JSON.stringify([members[0].email, x])),
      JSON.stringify([...members.map((m) => m.email), "third@example.invalid"]),
      JSON.stringify(members),
    ].map((allowed) => ({ identity: members[0], allowed })),
  ]) {
    const mf = localRuntime(options);
    try {
      for (const url of [
        origin,
        api,
        ...[
          "/listing/yokado",
          "/listing/fuji",
          "/listing/inageya",
          "/listing/yaoko",
          "/listing/sundrug",
          "/fuji-reader/pdf.min.mjs",
          "/fuji-reader/pdf.worker.min.mjs",
          "/fuji-reader/LICENSE",
          "/api/profile",
          "/api/push",
          "/sw.js",
          "/manifest.webmanifest",
          "/icon-192.png",
          "/icon-512.png",
          "/icon-maskable-512.png",
          "/apple-touch-icon.png",
        ].map((path) => origin + path),
      ]) {
        const res = await mf.dispatchFetch(url, { headers: forged });
        assert.equal(res.status, 403);
        assert.equal(res.headers.get("cache-control"), "private, no-store");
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
    const owner = await ownerOf(mf);
    const send = async (change) => {
      const response = await mf.dispatchFetch(
        api,
        change
          ? {
              method: "POST",
              headers,
              body: JSON.stringify({ ...change, owner }),
            }
          : {},
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const page = await mf.dispatchFetch(origin);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<title>Shopping Hub<\/title>/);
    for (const [, path] of html.matchAll(/"(\/assets\/[^"]+)"/g)) {
      const res = await mf.dispatchFetch(origin + path);
      assert.equal(res.status, 200);
      assert.ok((await res.text()).length > 0);
    }
    const { now } = await send();
    const id = crypto.randomUUID();
    const add = {
      kind: "add",
      author: members[0].name,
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
    // ランタイムの時計は変えず、合成した購入データだけを期限切れ直前にする。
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
    // 以前に予約した1日後の Alarm を再現する。発火時点では保存済みの購入から
    // まだ1日しか経っていない。その直後に別の行が期限切れになる。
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
    const owner = await ownerOf(first);
    const response = await first.dispatchFetch(api, {
      method: "POST",
      headers,
      body: JSON.stringify({
        kind: "add",
        author: members[0].name,
        owner,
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
    const { items } = await response.json();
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
    const owner = await ownerOf(mf);
    const send = async (change) => {
      const res = await mf.dispatchFetch(
        api,
        change
          ? {
              method: "POST",
              headers,
              body: JSON.stringify({ ...change, owner }),
            }
          : {},
      );
      assert.equal(res.status, 200);
      return (await res.json()).items;
    };
    const add = (name, due) => ({
      kind: "add",
      author: members[0].name,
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
    // 隔離したテスト用データベースに、制約の厳しいスキーマを再現する。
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

test("only authenticated entry JS and CSS have private immutable responses", async () => {
  const mf = localRuntime({ identity: members[0] });
  try {
    const html = await mf.dispatchFetch(origin);
    assert.equal(html.headers.get("cache-control"), "private, no-store");
    const paths = Array.from(
      (await html.text()).matchAll(/"(\/assets\/[^"]+)"/g),
      (m) => m[1],
    );
    assert.deepEqual(paths.map((path) => path.split(".").at(-1)).sort(), [
      "css",
      "js",
    ]);
    const flyer = JSON.parse(readFileSync("dist/.vite/manifest.json", "utf8"))[
      "src/flyers/today.tsx"
    ];
    assert.equal(flyer.isDynamicEntry, true);
    for (const path of [...paths, `/${flyer.file}`, `/${flyer.css[0]}`]) {
      assert.match(path, /^\/assets\/(index|today)-[\w-]{8}\.(js|css)$/);
      const res = await mf.dispatchFetch(origin + path);
      assert.equal(res.status, 200);
      assert.equal(
        res.headers.get("cache-control"),
        "private, max-age=31536000, immutable",
      );
      assert.deepEqual(
        Buffer.from(await res.arrayBuffer()),
        readFileSync(`dist${path}`),
      );
      const denied = await mf.dispatchFetch(`${origin}${path}?test`);
      assert.equal(denied.status, 403);
      assert.equal(denied.headers.get("cache-control"), "private, no-store");
    }
    for (const filename of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
      const url = `${origin}/fuji-reader/${filename}`;
      const res = await mf.dispatchFetch(url);
      assert.equal(res.status, 200);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.deepEqual(
        bytes,
        readFileSync(`node_modules/pdfjs-dist/build/${filename}`),
      );
      const etag = res.headers.get("etag");
      assert.equal(
        etag,
        `W/"${createHash("sha256").update(bytes).digest("hex")}"`,
      );
      const cached = await mf.dispatchFetch(url, {
        headers: { "If-None-Match": etag },
      });
      assert.equal(cached.status, 304);
      assert.equal(
        cached.headers.get("cache-control"),
        "private, no-cache, must-revalidate",
      );
      assert.equal((await cached.arrayBuffer()).byteLength, 0);
    }
    for (const path of [
      "/.vite/manifest.json",
      "/assets/index-aaaaaaaa.js",
      "/assets/index.css",
    ]) {
      const missing = await mf.dispatchFetch(origin + path);
      assert.equal(missing.status, 404);
      assert.equal(missing.headers.get("cache-control"), "private, no-store");
    }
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
    assert.equal(manifest.id, "/");
    assert.equal(manifest.scope, "/");
    assert.equal(manifest.name, "Shopping Hub");
    assert.equal(manifest.short_name, "Shopping Hub");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    assert.deepEqual(
      manifest.icons.map(({ src, purpose, sizes, type }) => [
        src,
        purpose,
        sizes,
        type,
      ]),
      [
        ["/icon-192.png", "any", "192x192", "image/png"],
        ["/icon-512.png", "any", "512x512", "image/png"],
        ["/icon-maskable-512.png", "maskable", "512x512", "image/png"],
      ],
    );
    for (const { src, sizes } of [
      ...manifest.icons,
      { src: "/apple-touch-icon.png", sizes: "180x180" },
    ]) {
      const bytes = Buffer.from(
        await (await read(src, "image/png")).arrayBuffer(),
      );
      assert.equal(bytes.toString("ascii", 1, 4), "PNG");
      assert.deepEqual(bytes, readFileSync(`dist${src}`));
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
    const owners = await pair(mf);
    const post = async (user, path, body, status = 200) => {
      const r = await mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: { ...headers, "x-test-user": user },
        body: JSON.stringify({
          owner: owners[user],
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
      { action: "enable", subscription: a, owner: owners.b },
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
    assert.deepEqual(await push("a", a, "status"), { enabled: true });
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
      author: members[0].name,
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
    await waitFor(4);
    const sent = async () =>
      (await db.exec("SELECT * FROM sent ORDER BY rowid")).map((r) =>
        partner.read(r, vapid, "https://web.push.apple.com"),
      );
    const log = await sent();
    assert.deepEqual(log.map((r) => r.kind).sort(), [
      "add",
      "add",
      "buy",
      "delete",
    ]);
    for (const row of log)
      assert.deepEqual(Object.keys(row).sort(), ["id", "kind", "status"]);
    assert.equal(new Set(log.map((r) => r.id)).size, 4);
    assert.deepEqual(await push("b", b, "disable"), { enabled: false });
    await push("b", device("retry"));
    await push("b", device("gone"));
    await push("b", device("missing"));
    const extra = { ...add, id: crypto.randomUUID(), issued: Date.now() };
    await send(extra);
    await waitFor(8);
    const attempts = (await sent()).slice(4);
    assert.deepEqual(
      attempts.map((x) => x.status).sort(),
      [201, 404, 410, 503],
    );
    assert.equal(new Set(attempts.map((x) => x.id)).size, 1);
    assert.equal((await db.exec("SELECT 1 FROM devices")).length, 2);
    assert.deepEqual(await db.exec("SELECT 1 FROM deliveries"), []);
    await send({ kind: "buy", id: extra.id, version: 0 });
    await waitFor(9);
    await db.exec(
      "UPDATE items SET bought=? WHERE id=?",
      Date.now() - 7 * 86400000,
      extra.id,
    );
    const expired = await send({ kind: "undo", id: extra.id, version: 1 });
    assert.deepEqual(expired.items, []);
    await send({ kind: "delete", id: extra.id, version: 1 });
    assert.deepEqual(await db.exec("SELECT 1 FROM deliveries"), []);
    assert.equal((await sent()).length, 9);
  } finally {
    await mf.dispose();
  }
});

function pairedTest(vapid, pushService) {
  const identities = {
    a: members[0],
    b: members[1],
    c: {
      ...members[0],
      email: "c@example.invalid",
      user_uuid: "00000000-0000-4000-8000-000000000003",
    },
    reauth: { ...members[0], email: "A@EXAMPLE.INVALID" },
    switched: { ...members[0], email: members[1].email },
    recycled: {
      ...members[0],
      user_uuid: "00000000-0000-4000-8000-000000000004",
    },
  };

  return localRuntime({
    vapid,
    mockPush: true,
    pushService,
    entry: `
 import worker from "./worker.js";
 export {ShoppingList} from "${pushService ? "./worker.js" : "./mock.js"}";
 export default {fetch(req,env){
   const user=req.headers.get("x-test-user");
   const identity=${JSON.stringify(identities)}[user];
   return worker.fetch(req,env,{access:{aud:"local",getIdentity:async()=>identity}});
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
    const owner = await ownerOf(mf, "a");
    const user = { "x-test-user": "a" };
    const res = await mf.dispatchFetch(api, { headers: user });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).pushKey, undefined);
    const input = {
      owner,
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

test("FCM and Mozilla each receive one purchase and one return to the list, never self or stale changes", async () => {
  const vapid = testVapid(),
    mf = pairedTest(vapid);
  try {
    const owners = await pair(mf);
    const post = async (user, path, fields, expected = 200) => {
      const response = await mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: { ...headers, "x-test-user": user },
        body: JSON.stringify({
          owner: owners[user],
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
      author: members[0].name,
      id: crypto.randomUUID(),
      name: "秘密の品名",
      message: "秘密の補足",
      issued: Date.now(),
      due: null,
    };
    await post("a", "/api/list", add);
    // 操作した本人の端末2台はどちらも通知を受け取らない。
    for (const device of devices)
      await post("b", "/api/push", {
        action: "enable",
        subscription: {
          ...device,
          endpoint: `${device.endpoint}-b`,
          keys: receiver().keys,
        },
      });
    const send = (kind, version) =>
      post("b", "/api/list", { kind, version, id: add.id });
    await Promise.all([send("buy", 0), send("buy", 0)]);
    await Promise.all([
      send("undo", 1),
      send("undo", 1),
      post("a", "/api/list", { kind: "delete", version: 0, id: add.id }),
    ]);
    await send("undo", 1); // 古いタブからの再送。
    await send("buy", 0);
    const snapshot = await send("undo", 2); // すでに未購入。
    assert.equal(snapshot.items.length, 1);
    assert.equal(snapshot.items[0].version, 2);
    assert.equal(snapshot.items[0].bought, null);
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
    assert.deepEqual(await db.exec("SELECT 1 FROM deliveries"), []);
    assert.equal(delivered.length, 4);
    const received = delivered.map((row) => {
      const token = JSON.parse(row.headers).Authorization.split(".")[1];
      const aud = JSON.parse(Buffer.from(token, "base64url")).aud;
      const event =
        aud === "https://fcm.googleapis.com"
          ? fcm.read(row, vapid, "https://fcm.googleapis.com")
          : moz.read(row, vapid, "https://updates.push.services.mozilla.com");
      return { aud, event, payload: Buffer.from(row.payload) };
    });
    // 取り消しでは新たに add 通知を送る。品目は増やさず、通信形式も変えない。
    for (const kind of ["buy", "add"]) {
      const pair = received.filter(({ event }) => event.kind === kind);
      assert.equal(pair.length, 2);
      const [one, two] = pair;
      assert.notEqual(one.aud, two.aud);
      assert.deepEqual(one.event, two.event);
      assert.equal(one.event.status, 201);
      assert.ok(!one.payload.equals(two.payload));
    }
    assert.equal(new Set(received.map(({ event }) => event.id)).size, 2);
    assert.equal((await db.exec("SELECT 1 FROM devices")).length, 4);
  } finally {
    await mf.dispose();
  }
});

function client(mf, user) {
  return async (url, body, status = 200, extra = {}) => {
    const res = await mf.dispatchFetch(url, {
      headers: { ...userHeaders(user), ...extra },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const text = await res.text();
    assert.doesNotMatch(
      text,
      /@example|user_uuid|00000000-0000-4000|uid:|author_account|endpoint|p256dh/,
    );
    return text ? JSON.parse(text) : null;
  };
}

test("only the two verified UUIDs can use the household, even across restart", async () => {
  const mf = pairedTest(testVapid());
  try {
    const outsider = client(mf, "c");
    for (const url of [origin, profile, api, `${origin}/sw.js`])
      await outsider(url, null, 403, forged);
    const [a, b] = await Promise.all(["a", "b"].map((u) => client(mf, u)(api)));
    assert.notEqual(a.owner, b.owner);
    await mf.unsafeEvictDurableObject(...target);
    for (const u of ["c", "switched", "recycled"])
      await client(mf, u)(api, null, 403);
    assert.equal((await client(mf, "reauth")(api)).owner, a.owner);
  } finally {
    await mf.dispose();
  }
});

test("allowlist order and case do not change ownership, but a replacement never acquires the previous household", async () => {
  await mkdir("test-results", { recursive: true });
  const persist = await mkdtemp(resolve("test-results/allowlist-"));
  const identity = members[0];
  const original = localRuntime({ identity, persist });
  let owner;
  try {
    owner = await ownerOf(original);
  } finally {
    await original.dispose();
  }
  for (const [allowed, status] of [
    [["B@EXAMPLE.INVALID", "a@example.invalid"], 200],
    [["c@example.invalid", "a@example.invalid"], 403],
    [["b@example.invalid", "c@example.invalid"], 403],
    [members.map((m) => m.email), 200],
  ]) {
    const mf = localRuntime({
      identity,
      persist,
      allowed: JSON.stringify(allowed),
    });
    try {
      const response = await mf.dispatchFetch(api);
      assert.equal(response.status, status);
      if (status === 200) assert.equal((await response.json()).owner, owner);
    } finally {
      await mf.dispose();
    }
  }
});

const target = ["shared-shopping-list", "ShoppingList", { name: "household" }];
const pushUrl = `${origin}/api/push`;
test("names are validated item snapshots, not identity or permission to write", async () => {
  const mf = pairedTest(testVapid());
  try {
    const a = client(mf, "a"),
      b = client(mf, "b");
    const { owner } = await a(api);
    const other = (await b(api)).owner;
    await a(profile, null, 404);
    await a(profile, { owner, name: "旧", revision: 1 }, 404);
    const add = {
      owner,
      id: crypto.randomUUID(),
      kind: "add",
      name: "牛乳",
      due: null,
      issued: Date.now(),
    };
    await a(api, add, 403);
    for (const value of [
      null,
      ["x"],
      1,
      "",
      " ",
      "あ".repeat(25),
      "a\nb",
      "\u200b",
      "a\u202eb",
      "\ud800",
      "test@example.invalid",
    ])
      await a(api, { ...add, author: value }, 400);
    const first = { ...add, author: " Ａｏ " };
    await b(api, first, 403);
    await a(api, first, 403, { origin: "https://wrong.invalid" });
    await a(api, first, 403, { "content-type": "text/plain" });
    await a(api, first);
    await b(api, { owner: other, kind: "buy", id: add.id, version: 0 });
    await a(api, { ...first, author: "新名" });
    await b(api, { ...first, owner: other, id: crypto.randomUUID() });
    const snapshot = await a(api, {
      ...first,
      id: crypto.randomUUID(),
      author: "新名",
    });
    assert.deepEqual(
      snapshot.items.map((x) => x.author),
      ["Ao", "新名", "Ao"],
    );
    assert.equal(snapshot.items[2].version, 1);
    assert.ok(snapshot.items[2].bought);
    assert.equal(Object.hasOwn(snapshot, "viewer"), false);
    assert.equal(Object.hasOwn(snapshot, "revision"), false);
    assert.deepEqual((await b(api)).items, snapshot.items);
    const db = await mf.unsafeGetDurableObjectStorage(...target);
    assert.deepEqual(
      await db.exec("SELECT 1 FROM sqlite_master WHERE name='profiles'"),
      [],
    );
  } finally {
    await mf.dispose();
  }
});
// 旧版のテスト用の不透明な識別子。HTTP 経由では渡さない。
function legacyPin(i) {
  const hash = (...v) =>
    createHash("sha256").update(JSON.stringify(v)).digest("base64");
  return {
    account: `uid:${hash("account", "local", members[i].user_uuid)}`,
    binding: hash(
      "grant",
      "local",
      members.map((m) => m.email),
      i,
    ),
  };
}
async function seedProfile(db, unbound = false) {
  await db.exec(
    "CREATE TABLE profiles(account TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, slot INTEGER NOT NULL UNIQUE CHECK(slot IN (1,2)))",
  );
  const { account, binding } = legacyPin(0);
  await db.exec("INSERT INTO profiles VALUES(?,'当時の名前',3,1)", account);
  if (!unbound) {
    await db.exec("ALTER TABLE profiles ADD COLUMN binding TEXT");
    await db.exec("CREATE UNIQUE INDEX profile_binding ON profiles(binding)");
    await db.exec("UPDATE profiles SET binding=?", binding);
  }
  await db.exec("ALTER TABLE items ADD COLUMN author_account TEXT");
  await db.exec(
    "INSERT INTO items(rowid,id,name,due,message,bought,version,author_account) VALUES(9,?,'米','2099-02-01','特売',?,7,?)",
    crypto.randomUUID(),
    Date.now() - 86400000,
    account,
  );
  await db.exec(
    "INSERT INTO items(rowid,id,name,author) VALUES(14,?,'牛乳','旧名')",
    crypto.randomUUID(),
  );
  await db.exec(
    "INSERT INTO items(rowid,id,name,author_account) VALUES(26,?,'パン','missing')",
    crypto.randomUUID(),
  );
  await db.exec(
    "INSERT INTO additions VALUES(?,?)",
    crypto.randomUUID(),
    Date.now() + 600000,
  );
}
async function seedDevice(db, account) {
  const endpoint = `https://web.push.apple.com/${crypto.randomUUID()}`,
    keys = receiver().keys;
  await db.exec(
    "INSERT INTO devices VALUES(?,?,?,?,?)",
    endpoint,
    account,
    keys.p256dh,
    keys.auth,
    Date.now() + 600000,
  );
  const now = Date.now();
  await db.exec(
    "INSERT INTO deliveries VALUES(?,?,?,?,?,?)",
    crypto.randomUUID(),
    endpoint,
    "add",
    now + 300000,
    0,
    now + 240000,
  );
  return { endpoint, keys, expirationTime: null };
}
test("migrate author and proven device once, preserve identifiers and retries, discard ambiguous destinations", async () => {
  const mf = pairedTest(testVapid());
  try {
    let db = await mf.unsafeGetDurableObjectStorage(...target);
    await seedProfile(db);
    const good = await seedDevice(db, legacyPin(0).account);
    await seedDevice(db, "legacy-hash");
    const items =
      "SELECT rowid,id,name,due,message,bought,version FROM items ORDER BY rowid";
    const before = await db.exec(items),
      retry = await db.exec("SELECT * FROM additions");
    for (let i = 0; i < 2; i++) {
      await mf.unsafeEvictDurableObject(...target);
      const snapshot = await client(mf, "a")(api);
      db = await mf.unsafeGetDurableObjectStorage(...target);
      assert.deepEqual(
        snapshot.items.map((x) => x.author),
        ["旧名", "不明", "当時の名前"],
      );
      assert.deepEqual(await db.exec(items), before);
      assert.deepEqual(await db.exec("SELECT * FROM additions"), retry);
      assert.deepEqual(
        await db.exec("SELECT name FROM sqlite_master WHERE name='profiles'"),
        [],
      );
      assert.equal(
        (await db.exec("PRAGMA table_info(items)")).some(
          (c) => c.name === "author_account",
        ),
        false,
      );
      for (const table of ["devices", "deliveries"]) {
        const rows = await db.exec(`SELECT endpoint FROM ${table}`);
        assert.ok(rows.length === 1 && rows[0].endpoint === good.endpoint);
      }
      assert.deepEqual(
        await client(mf, "a")(pushUrl, {
          owner: snapshot.owner,
          subscription: good,
          action: "status",
        }),
        { enabled: true },
      );
      await client(mf, "b")(
        pushUrl,
        { owner: await ownerOf(mf, "b"), subscription: good, action: "enable" },
        409,
      );
    }
  } finally {
    await mf.dispose();
  }
});
test("unbound legacy account needs the original UUID and does not inherit subscriptions", async () => {
  const mf = pairedTest(testVapid());
  try {
    const db = await mf.unsafeGetDurableObjectStorage(...target);
    await seedProfile(db, true);
    await seedDevice(db, legacyPin(0).account);
    await mf.unsafeEvictDurableObject(...target);
    await client(mf, "recycled")(api, null, 403);
    await pair(mf);
    const upgraded = await mf.unsafeGetDurableObjectStorage(...target);
    for (const table of ["devices", "deliveries"])
      assert.deepEqual(await upgraded.exec(`SELECT 1 FROM ${table}`), []);
  } finally {
    await mf.dispose();
  }
});
test("changed household blocks all use and queued deliveries", async () => {
  const mf = pairedTest(testVapid());
  try {
    const db = await mf.unsafeGetDurableObjectStorage(...target);
    await seedProfile(db);
    await db.exec("UPDATE profiles SET binding='different'");
    await seedDevice(db, legacyPin(0).account);
    await mf.unsafeEvictDurableObject(...target);
    await client(mf, "a")(api, null, 403);
    await client(mf, "b")(api, null, 403);
    const upgraded = await mf.unsafeGetDurableObjectStorage(...target);
    assert.deepEqual(await upgraded.exec("SELECT 1 FROM deliveries"), []);
    assert.deepEqual(
      await upgraded.exec("SELECT 1 FROM sqlite_master WHERE name='sent'"),
      [],
    );
  } finally {
    await mf.dispose();
  }
});

// 実際のコンストラクターが失敗する前後で、テスト専用 DO が同じ隔離ストレージを読む。
// 別のエントリーや検査用ルートは配信バンドルに含めない。
test("a late migration failure rolls back the author rewrite, DDL and access pins", async () => {
  await mkdir("test-results", { recursive: true });
  const persist = await mkdtemp(resolve("test-results/rollback-"));
  const inspect = async (seed) => {
    const mf = localRuntime({
      persist,
      entry: `
   import {DurableObject} from "cloudflare:workers";
   export class ShoppingList extends DurableObject {
    fetch(req){
     const {sql,kv}=this.ctx.storage;
     if(req.method==="POST"){
       sql.exec("CREATE TABLE items(id TEXT PRIMARY KEY,name TEXT,author TEXT,author_account TEXT,due TEXT,bought INTEGER,version INTEGER)");
       sql.exec("INSERT INTO items VALUES('id','bread',NULL,'uid:1',NULL,NULL,3)");
       sql.exec("CREATE TABLE profiles(account TEXT PRIMARY KEY,name TEXT,binding TEXT)");
       sql.exec("INSERT INTO profiles VALUES('uid:1','old','mock')");
       // Last step of the migration cannot clean this malformed retry table.
       sql.exec("CREATE TABLE additions(id TEXT PRIMARY KEY)");
     }
     return Response.json({items:sql.exec("SELECT rowid,* FROM items").toArray(),profiles:sql.exec("SELECT * FROM profiles").toArray(),pinned:!!kv.get("access")});
    }
   }
   export default {fetch(req,env){return env.LIST.get(env.LIST.idFromName("household")).fetch(req)}};`,
    });
    try {
      return await (
        await mf.dispatchFetch(api, { method: seed ? "POST" : "GET" })
      ).json();
    } finally {
      await mf.dispose();
    }
  };
  const before = await inspect(true);
  const mf = localRuntime({ identity: members[0], persist });
  try {
    const response = await mf.dispatchFetch(api);
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "");
  } finally {
    await mf.dispose();
  }
  assert.deepEqual(await inspect(false), before);
});

test("workerd sends the partner's purchase via fetch and never follows redirects", async () => {
  const vapid = testVapid();
  const android = receiver();
  const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
  const requests = [];
  // ランタイムが fetch オプションを検証した後に通信を捕捉し、ネットワークには出さない。
  const mf = pairedTest(vapid, async (request) => {
    const headers = {};
    for (const name of [
      "Authorization",
      "Content-Encoding",
      "Content-Type",
      "TTL",
    ])
      headers[name] = request.headers.get(name);
    requests.push({
      expected: request.url === endpoint && request.method === "POST",
      headers: JSON.stringify(headers),
      payload: await request.arrayBuffer(),
    });
    return new Response(null, {
      status: 307,
      headers: { location: "https://redirect.invalid/" },
    });
  });
  try {
    const a = client(mf, "a");
    const { owner } = await a(api);
    const subscription = { endpoint, keys: android.keys, expirationTime: null };
    assert.ok(
      (await a(pushUrl, { owner, action: "enable", subscription })).enabled,
    );
    const id = crypto.randomUUID();
    await a(api, {
      owner,
      id,
      kind: "add",
      name: "牛乳",
      author: members[0].name,
      due: null,
      issued: Date.now(),
    });
    await mf.unsafeEvictDurableObject(...target);
    const b = client(mf, "b");
    const buy = { owner: (await b(api)).owner, kind: "buy", version: 0, id };
    await b(api, buy);
    await b(api, buy);
    const db = await mf.unsafeGetDurableObjectStorage(...target);
    const pending = () => db.exec("SELECT 1 FROM deliveries");
    for (let i = 0; i < 50 && (await pending()).length; i++) await delay(100);
    assert.equal(requests.length, 1);
    assert.equal((await pending()).length, 0);
    assert.ok(requests[0].expected);
    assert.equal(
      android.read(requests[0], vapid, "https://fcm.googleapis.com").kind,
      "buy",
    );
  } finally {
    await mf.dispose();
  }
});
