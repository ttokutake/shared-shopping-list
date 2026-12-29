import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { day, today } from "../src/model.ts";
import { startPreview } from "./seed.mjs";

test("seed rejects target overrides and E2E mode before starting workerd", () => {
  for (const args of [
    ["--port", "3000"],
    ["--host", "0.0.0.0"],
    ["--persist", ".wrangler/local"],
    ["https://example.invalid"],
    [],
  ]) {
    const result = spawnSync(process.execPath, ["scripts/seed.mjs", ...args], {
      env: { ...process.env, LIST_E2E: args.length ? "0" : "1" },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dev:seed accepts no options or E2E mode/);
    assert.equal(result.stdout, "");
  }
});

test("each preview has its own four rows, synthetic user and no push", async (t) => {
  const open = async () => {
    const runtime = await startPreview();
    t.after(() => runtime.dispose());
    const { origin } = await runtime.ready;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    return async (change) => {
      const res = await runtime.dispatchFetch(`${origin}/api/list`, {
        method: change ? "POST" : "GET",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(change),
      });
      assert.equal(res.status, 200);
      return res.json();
    };
  };
  const first = await open();
  const { items, owner, now, pushKey } = await first();
  assert.equal(pushKey, undefined);
  assert.deepEqual(
    items.map((i) => [i.name, i.author, i.due, i.bought !== null]),
    [
      ["牛乳", "あおい", today(now - day), false],
      ["卵", "はる", today(now), false],
      ["食パン", "あおい", null, false],
      ["りんご", "はる", null, true],
    ],
  );
  const apple = items[3];
  await first({ owner, kind: "undo", id: apple.id, version: apple.version });
  const second = await open();
  assert.deepEqual(
    (await second()).items.map((i) => i.id),
    items.map((i) => i.id),
  );
  assert.equal((await first()).items[3].bought, null);
  assert.ok((await second()).items[3].bought);
});
