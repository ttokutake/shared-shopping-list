import type { SqlStorage, SyncKvStorage } from "@cloudflare/workers-types";

export type Pin = { account: string; binding: string | null };

// 現行のアプリスキーマ。既存データは後続の処理で移行する。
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

// KV と購読の整理も含め、DO の起動時トランザクション内で実行する。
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

  // 旧アカウントとの紐付けとプロフィールが残っているうちに名前を確定する。
  if (hasAccount && legacy.length) {
    sql.exec(`UPDATE items SET author=COALESCE(
      (SELECT name FROM profiles WHERE account=items.author_account AND trim(name)<>''),
      author) WHERE author_account IS NOT NULL`);
  }
  if (rebuild) sql.exec("ALTER TABLE items RENAME TO legacy_items");
  createTables(sql);
  if (rebuild) {
    // 同順位なら rowid で挿入順に並べる。削除による欠番もそのまま残す。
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
  // 所有者を確認できないエンドポイントには保留中のメッセージを送信も移管もしない。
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
