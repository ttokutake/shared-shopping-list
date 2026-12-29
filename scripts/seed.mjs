import { existsSync } from "node:fs";
import { day, today } from "../src/model.ts";
import { localEntry } from "./dev.mjs";
import { localRuntime, members } from "./runtime.mjs";

// Always own a fresh in-memory runtime. Never take a database, URL or port.
export async function startPreview() {
  if (!existsSync("bundle/worker.js")) throw Error("Run pnpm build first");
  const runtime = localRuntime({ entry: localEntry(), offline: true });
  try {
    const origin = (await runtime.ready).origin;
    const url = `${origin}/api/list`;
    const list = await runtime.dispatchFetch(url);
    if (!list.ok) throw Error("Local list unavailable");
    const { now, owner, items, pushKey } = await list.json();
    if (items.length || pushKey) throw Error("Expected a fresh offline list");

    // The normal add API correctly rejects past deadlines. Insert the initial
    // rows together, then buy through the app to schedule the real cleanup.
    const sql = await runtime.unsafeGetDurableObjectStorage(
      "shared-shopping-list",
      "ShoppingList",
      { name: "household" },
    );
    const [a, b] = members;
    const bought = "10000000-0000-4000-8000-000000000004";
    await sql.exec(
      `INSERT INTO items(id, name, due, author) VALUES
        ('10000000-0000-4000-8000-000000000001', '牛乳', ?, ?),
        ('10000000-0000-4000-8000-000000000002', '卵', ?, ?),
        ('10000000-0000-4000-8000-000000000003', '食パン', NULL, ?),
        (?, 'りんご', NULL, ?)`,
      today(now - day),
      a.name,
      today(now),
      b.name,
      a.name,
      bought,
      b.name,
    );
    const result = await runtime.dispatchFetch(url, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ owner, kind: "buy", id: bought, version: 0 }),
    });
    if (
      !result.ok ||
      !(await result.json()).items.some(
        (item) => item.id === bought && item.bought !== null,
      )
    )
      throw Error("Local purchase failed");
    return runtime;
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}

if (import.meta.main) {
  if (process.argv.length !== 2 || process.env.LIST_E2E === "1")
    throw Error("dev:seed accepts no options or E2E mode");
  const runtime = await startPreview();
  console.log((await runtime.ready).href);
}
