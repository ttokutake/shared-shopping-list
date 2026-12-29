import type { SqlStorage } from "@cloudflare/workers-types";
import { day } from "../src/model.ts";
import { allowed, type Device, type Registration } from "./subscription.ts";

// The committed event is the source of truth. Network delivery can be retried.
export function nextRetry(
  status: number,
  attempts: number,
  now: number,
  expires: number,
) {
  if (status !== 429 && status !== 408 && status < 500) return;
  const delay = [5000, 30000, 120000][attempts];
  if (delay !== undefined && now < expires)
    return Math.min(now + delay, expires);
}

type EventKind = "add" | "buy" | "delete";
export type Transport = {
  publicKey: string;
  encode: (device: Device, data: string, ttl: number) => Promise<RequestInit>;
  request: typeof fetch;
};

type Delivery = {
  id: string;
  endpoint: string;
  kind: EventKind;
  expires: number;
  attempts: number;
  p256dh: string;
  auth: string;
  until: number;
};
export class PushQueue {
  private sql: SqlStorage;
  constructor(sql: SqlStorage) {
    this.sql = sql;
  }
  register(input: Registration, account: string, now: number) {
    const {
      action,
      subscription: {
        endpoint,
        keys: { p256dh, auth },
        expirationTime,
      },
    } = input;
    this.clean(now);
    const old = this.sql
      .exec<{ account: string; p256dh: string; auth: string }>(
        "SELECT account,p256dh,auth FROM devices WHERE endpoint=?",
        endpoint,
      )
      .toArray()[0];
    if (
      old &&
      (old.account !== account || old.auth !== auth || old.p256dh !== p256dh)
    )
      return "conflict";
    if (
      action === "disable" ||
      (expirationTime !== null && expirationTime <= now)
    ) {
      if (old) this.sql.exec("DELETE FROM devices WHERE endpoint=?", endpoint);
      return "disabled";
    }
    if (action === "status" && !old) return "disabled";
    const until = Math.min(now + 90 * day, expirationTime ?? Infinity);
    if (old) {
      this.sql.exec(
        "UPDATE devices SET until=? WHERE endpoint=? AND (until<? OR until>?)",
        until,
        endpoint,
        until - day,
        until,
      );
    } else {
      if (
        this.sql
          .exec<{ n: number }>(
            "SELECT count(*) AS n FROM devices WHERE account=?",
            account,
          )
          .one().n >= 5
      )
        return "limit";
      this.sql.exec(
        "INSERT INTO devices VALUES(?,?,?,?,?)",
        endpoint,
        account,
        p256dh,
        auth,
        until,
      );
    }
    return "enabled";
  }
  enqueue(kind: EventKind, recipient: string, now: number) {
    // Give concurrent commits one wake-up, without scheduling an already overdue alarm.
    this.sql.exec(
      "INSERT INTO deliveries SELECT ?,endpoint,?,?,0,? FROM devices WHERE account=? AND until>?",
      crypto.randomUUID(),
      kind,
      now + 300000,
      now + 100,
      recipient,
      now,
    );
    this.sql.exec(
      "DELETE FROM deliveries WHERE rowid IN (SELECT rowid FROM deliveries ORDER BY rowid DESC LIMIT -1 OFFSET 100)",
    );
  }
  discard() {
    this.sql.exec("DELETE FROM deliveries");
  }
  clean(now: number) {
    this.sql.exec("DELETE FROM devices WHERE until<=?", now);
    this.sql.exec("DELETE FROM deliveries WHERE expires<=?", now);
  }
  next() {
    return this.sql
      .exec<{ t: number | null }>(
        "SELECT min(t) AS t FROM (SELECT min(due) t FROM deliveries UNION ALL SELECT min(until) FROM devices)",
      )
      .one().t;
  }
  async drain(transport: Transport, now: number) {
    const due = this.sql
      .exec<Delivery>(
        "SELECT * FROM deliveries JOIN devices USING(endpoint) WHERE due<=? ORDER BY due LIMIT 4",
        now,
      )
      .toArray();
    await Promise.all(
      due.map(async (row) => {
        const { id, kind, endpoint, p256dh, auth, until, attempts, expires } =
          row;
        let status = 400;
        if (allowed(endpoint)) {
          try {
            const init = await transport.encode(
              { endpoint, keys: { p256dh, auth }, expirationTime: until },
              JSON.stringify({ id, kind }),
              Math.ceil((Math.min(expires, until) - now) / 1000),
            );
            // An opt-out while encrypting cancels the pending delivery.
            if (
              !this.sql
                .exec(
                  `SELECT 1 FROM deliveries JOIN devices USING(endpoint)
                   WHERE id=? AND endpoint=? AND min(expires,until)>?`,
                  id,
                  endpoint,
                  Date.now(),
                )
                .toArray().length
            )
              return;
            const response = await transport.request(endpoint, {
              ...init,
              method: "POST",
              // Workers supports manual without a compatibility flag. Never follow Location.
              redirect: "manual",
              signal: AbortSignal.timeout(4000),
            });
            status = response.status;
            await response.body?.cancel().catch(() => {});
          } catch {
            status = 503;
          }
        }
        const retry = nextRetry(status, attempts, Date.now(), expires);
        if (status === 404 || status === 410) {
          // An opt-out removes the old delivery. A new subscription can
          // reuse the endpoint and keys before the previous request finishes.
          this.sql.exec(
            `DELETE FROM devices WHERE endpoint=? AND auth=? AND p256dh=?
             AND EXISTS (SELECT 1 FROM deliveries WHERE id=? AND endpoint=?)`,
            endpoint,
            auth,
            p256dh,
            id,
            endpoint,
          );
        } else if (retry !== undefined) {
          this.sql.exec(
            "UPDATE deliveries SET attempts=attempts+1,due=? WHERE id=? AND endpoint=?",
            retry,
            id,
            endpoint,
          );
        } else {
          this.sql.exec(
            "DELETE FROM deliveries WHERE id=? AND endpoint=?",
            id,
            endpoint,
          );
        }
      }),
    );
  }
}
