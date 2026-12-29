import type { SqlStorage } from "@cloudflare/workers-types";
import { type Change, type Item, purchaseRetention } from "../src/model.ts";
import { Profiles } from "./profiles.ts";

export class Store {
  readonly profiles: Profiles;
  private sql: SqlStorage;
  constructor(sql: SqlStorage) {
    this.sql = sql;
    this.profiles = new Profiles(sql);
    // The initial release already permits NULL. Only rebuild a stricter legacy table.
    const columns = sql
      .exec<{ name: string; notnull: number }>("PRAGMA table_info(items)")
      .toArray();
    const hasAccount = columns.some((c) => c.name === "author_account");
    const hasMessage = columns.some((column) => column.name === "message");
    const requiredDue = columns.some(
      (column) => column.name === "due" && column.notnull === 1,
    );
    if (requiredDue) sql.exec("ALTER TABLE items RENAME TO items_required_due");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT, due TEXT, author TEXT, bought INTEGER, version INTEGER DEFAULT 0)",
    );
    if (requiredDue || !hasMessage)
      sql.exec("ALTER TABLE items ADD COLUMN message TEXT NOT NULL DEFAULT ''");
    if (requiredDue || !hasAccount)
      sql.exec("ALTER TABLE items ADD COLUMN author_account TEXT");
    if (requiredDue) {
      const fields = [
        "rowid,id,name,due,author,bought,version",
        ...(hasMessage ? ["message"] : []),
        ...(hasAccount ? ["author_account"] : []),
      ].join(",");
      sql.exec(
        `INSERT INTO items(${fields}) SELECT ${fields} FROM items_required_due`,
      );
      sql.exec("DROP TABLE items_required_due");
    }

    // Only identifiers survive an early deletion, until add retries expire.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS additions (id TEXT PRIMARY KEY, until INTEGER)",
    );
  }
  read(now: number) {
    return this.sql
      .exec<Item & Record<string, string | number | null>>(
        `SELECT i.id,i.name,i.due,i.message,i.bought,i.version,
                COALESCE(p.name, i.author || '（旧）', '不明') AS author
         FROM items i LEFT JOIN profiles p ON p.account=i.author_account
         WHERE bought IS NULL OR bought > ?
         ORDER BY bought IS NOT NULL, due IS NULL, due, i.rowid`,
        now - purchaseRetention,
      )
      .toArray();
  }
  apply(c: Change, account: string, now: number) {
    if (c.kind === "add") {
      if (
        this.sql.exec(
          "INSERT OR IGNORE INTO additions VALUES (?,?)",
          c.id,
          c.issued + 600000,
        ).rowsWritten
      ) {
        return (
          this.sql.exec(
            "INSERT OR IGNORE INTO items(id,name,due,message,author_account) VALUES (?,?,?,?,?)",
            c.id,
            c.name.trim(),
            c.due,
            c.message?.trim() ?? "",
            account,
          ).rowsWritten > 0
        );
      }
    } else if (c.kind === "delete") {
      return (
        this.sql.exec(
          "DELETE FROM items WHERE id=? AND version=?",
          c.id,
          c.version,
        ).rowsWritten > 0
      );
    } else {
      return (
        this.sql.exec(
          "UPDATE items SET bought=?,version=version+1 WHERE id=? AND version=? AND (bought IS NULL)=?",
          c.kind === "buy" ? now : null,
          c.id,
          c.version,
          Number(c.kind === "buy"),
        ).rowsWritten > 0
      );
    }
    return false;
  }
  clean(now: number) {
    this.sql.exec("DELETE FROM items WHERE bought<=?", now - purchaseRetention);
    this.sql.exec("DELETE FROM additions WHERE until<=?", now);
  }
  next() {
    return this.sql
      .exec<{ t: number | null }>("SELECT min(bought) AS t FROM items")
      .one().t;
  }
}
