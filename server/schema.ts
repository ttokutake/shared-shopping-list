import type { SqlStorage, SyncKvStorage } from "@cloudflare/workers-types";

export type Pin = { account: string; binding: string | null };

// Current application schema. Existing data is upgraded below.
function createTables(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    name TEXT,
    due TEXT,
    author TEXT,
    bought INTEGER,
    version INTEGER DEFAULT 0,
    message TEXT NOT NULL DEFAULT ''
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS additions (
    id TEXT PRIMARY KEY,
    until INTEGER
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS devices (
    endpoint TEXT PRIMARY KEY,
    account TEXT,
    p256dh TEXT,
    auth TEXT,
    until INTEGER
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT,
    endpoint TEXT REFERENCES devices(endpoint) ON DELETE CASCADE,
    kind TEXT,
    expires INTEGER,
    attempts INTEGER,
    due INTEGER,
    PRIMARY KEY(id, endpoint)
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(due)");
}

// Run inside the DO's startup transaction, including KV and subscription cleanup.
export function migrateSchema(
  sql: SqlStorage,
  kv: Pick<SyncKvStorage, "get" | "put">,
): Pin[] {
  const legacy = sql
    .exec<{ name: string }>("PRAGMA table_info(profiles)")
    .toArray();
  const columns = sql
    .exec<{ name: string; notnull: number }>("PRAGMA table_info(items)")
    .toArray();
  const hasAccount = columns.some((c) => c.name === "author_account");
  const hasMessage = columns.some((c) => c.name === "message");
  const rebuild =
    hasAccount || columns.some((c) => c.name === "due" && c.notnull === 1);

  // Resolve names while the old account links and profiles still exist.
  if (hasAccount && legacy.length) {
    sql.exec(`UPDATE items SET author=COALESCE(
      (SELECT name FROM profiles WHERE account=items.author_account AND trim(name)<>''),
      author) WHERE author_account IS NOT NULL`);
  }
  if (rebuild) sql.exec("ALTER TABLE items RENAME TO legacy_items");
  createTables(sql);
  if (rebuild) {
    // rowid is the insertion-order tiebreaker, including gaps after deletes.
    const fields =
      "rowid,id,name,due,author,bought,version" +
      (hasMessage ? ",message" : "");
    sql.exec(`INSERT INTO items(${fields}) SELECT ${fields} FROM legacy_items`);
    sql.exec("DROP TABLE legacy_items");
  } else if (columns.length && !hasMessage) {
    sql.exec("ALTER TABLE items ADD COLUMN message TEXT NOT NULL DEFAULT ''");
  }

  let pins = kv.get<Pin[]>("access") ?? [];
  if (legacy.length) {
    const bound = legacy.some((c) => c.name === "binding");
    const rows = sql
      .exec<Pin>(
        bound
          ? "SELECT account,binding FROM profiles"
          : "SELECT account,NULL AS binding FROM profiles",
      )
      .toArray();
    if (
      pins.length ||
      rows.length > 2 ||
      new Set(rows.map((p) => p.account)).size !== rows.length ||
      rows.some(
        (p) =>
          !p.account ||
          (p.binding !== null &&
            (!p.binding ||
              rows.some((q) => q !== p && p.binding === q.binding))),
      )
    )
      throw Error("Ambiguous access migration");
    pins = rows;
    kv.put("access", rows);
    sql.exec("DROP TABLE profiles");
  }
  // Unproven endpoints cannot receive or transfer pending messages.
  const [a, b] = pins
    .filter((p) => p.binding && /^uid:[A-Za-z0-9+/]{43}=$/.test(p.account))
    .map((p) => p.account);
  sql.exec(
    "DELETE FROM devices WHERE account IS NULL OR account='' OR account NOT IN (?,?)",
    a ?? "",
    b ?? "",
  );
  return pins;
}
