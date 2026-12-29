import type { SqlStorage } from "@cloudflare/workers-types";
import {
  type Change,
  type Item,
  normalizeName,
  purchaseRetention,
  retryWindow,
} from "../src/model.ts";

export class Store {
  private sql: SqlStorage;
  private sweepAt = Infinity;
  // Only this DO writes items. Invalidate before writes, including a rollback.
  private oldestPurchase: number | null | undefined;
  constructor(sql: SqlStorage) {
    this.sql = sql;
  }
  // Reuse normal traffic. No timer, Alarm or SQL scan on an early poll.
  sweep(now: number) {
    this.sql.exec("DELETE FROM additions WHERE until<=?", now);
    this.sweepAt =
      this.sql
        .exec<{ t: number | null }>("SELECT min(until) AS t FROM additions")
        .one().t ?? Infinity;
  }
  read(now: number) {
    if (now >= this.sweepAt) this.sweep(now);
    return this.sql
      .exec<Item & Record<string, string | number | null>>(
        `SELECT i.id,i.name,i.due,i.message,i.bought,i.version,
                CASE WHEN trim(author)<>'' THEN author ELSE '不明' END AS author
         FROM items i
         WHERE bought IS NULL OR bought > ?
         ORDER BY bought IS NOT NULL, due IS NULL, due, i.rowid`,
        now - purchaseRetention,
      )
      .toArray();
  }
  apply(c: Change, now: number) {
    this.oldestPurchase = undefined;
    if (c.kind === "add") {
      const author = normalizeName(c.author);
      if (!author) return false;
      const until = c.issued + retryWindow;
      if (
        this.sql.exec(
          "INSERT OR IGNORE INTO additions VALUES (?,?)",
          c.id,
          until,
        ).rowsWritten
      ) {
        this.sweepAt = Math.min(this.sweepAt, until);
        return (
          this.sql.exec(
            "INSERT OR IGNORE INTO items(id,name,due,message,author) VALUES (?,?,?,?,?)",
            c.id,
            c.name.trim(),
            c.due,
            c.message?.trim() ?? "",
            author,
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
  clean(now: number, alarm = false) {
    this.oldestPurchase = undefined;
    this.sql.exec("DELETE FROM items WHERE bought<=?", now - purchaseRetention);
    if (alarm || now >= this.sweepAt) this.sweep(now);
  }
  next() {
    if (this.oldestPurchase !== undefined) return this.oldestPurchase;
    this.oldestPurchase = this.sql
      .exec<{ t: number | null }>("SELECT min(bought) AS t FROM items")
      .one().t;
    return this.oldestPurchase;
  }
}
