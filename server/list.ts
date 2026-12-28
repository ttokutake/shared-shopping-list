import type { SqlStorage } from "@cloudflare/workers-types";
import { type Change, day, type Item } from "../src/model.ts";

export class Store {
  private sql: SqlStorage;
  constructor(sql: SqlStorage) {
    this.sql = sql;
    // The initial release already permits NULL. Only rebuild a stricter legacy table.
    const requiredDue = sql
      .exec<{ name: string; notnull: number }>("PRAGMA table_info(items)")
      .toArray()
      .some((column) => column.name === "due" && column.notnull === 1);
    if (requiredDue) sql.exec("ALTER TABLE items RENAME TO items_required_due");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT, due TEXT, author TEXT, bought INTEGER, version INTEGER DEFAULT 0)",
    );
    if (requiredDue) {
      sql.exec(
        "INSERT INTO items(rowid,id,name,due,author,bought,version) SELECT rowid,id,name,due,author,bought,version FROM items_required_due",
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
        "SELECT * FROM items WHERE bought IS NULL OR bought > ? ORDER BY bought IS NOT NULL, due IS NULL, due, rowid",
        now - day,
      )
      .toArray();
  }
  apply(c: Change, author: string, now: number) {
    if (c.kind === "add") {
      if (
        this.sql.exec(
          "INSERT OR IGNORE INTO additions VALUES (?,?)",
          c.id,
          c.issued + 600000,
        ).rowsWritten
      ) {
        this.sql.exec(
          "INSERT OR IGNORE INTO items(id,name,due,author) VALUES (?,?,?,?)",
          c.id,
          c.name.trim(),
          c.due,
          author,
        );
      }
    } else if (c.kind === "delete") {
      this.sql.exec(
        "DELETE FROM items WHERE id=? AND version=?",
        c.id,
        c.version,
      );
    } else {
      this.sql.exec(
        "UPDATE items SET bought=?,version=version+1 WHERE id=? AND version=? AND (bought IS NULL)=?",
        c.kind === "buy" ? now : null,
        c.id,
        c.version,
        Number(c.kind === "buy"),
      );
    }
  }
  clean(now: number) {
    this.sql.exec("DELETE FROM items WHERE bought<=?", now - day);
    this.sql.exec("DELETE FROM additions WHERE until<=?", now);
  }
  next() {
    return this.sql
      .exec<{ t: number | null }>("SELECT min(bought) AS t FROM items")
      .one().t;
  }
}
