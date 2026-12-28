import type { SqlStorage } from "@cloudflare/workers-types";
import { day } from "../src/model.ts";

type Device = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime: number | null;
};
export type Registration = {
  action: "enable" | "disable" | "status";
  subscription: Device;
};
type EventKind = "add" | "buy" | "delete";
export type Transport = {
  publicKey: string;
  encode: (device: Device, data: string, ttl: number) => Promise<RequestInit>;
  request: typeof fetch;
};

export function allowed(endpoint: string) {
  if (typeof endpoint !== "string" || endpoint.length > 2048) return false;
  // Match the raw URL as well as its canonical form. No alternate ports,
  // credentials, escapes, query strings, fragments or arbitrary subdomains.
  return (
    /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|web\.push\.apple\.com)\/[A-Za-z0-9_:-]{16,1900}$/.test(
      endpoint,
    ) && new URL(endpoint).href === endpoint
  );
}
function decode(key: string, length: number) {
  if (
    typeof key !== "string" ||
    key.length !== length ||
    !/^[A-Za-z0-9_-]+$/.test(key)
  )
    throw Error();
  const raw = atob(key.replaceAll("-", "+").replaceAll("_", "/"));
  if (
    btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") !==
    key
  )
    throw Error();
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
export async function validate(
  input: unknown,
  now: number,
): Promise<Registration | undefined> {
  try {
    const {
      action,
      subscription: {
        endpoint,
        keys: { auth, p256dh },
        expirationTime,
      },
    } = input as Registration;
    if (
      !["enable", "disable", "status"].includes(action) ||
      !allowed(endpoint) ||
      (expirationTime !== null &&
        (!Number.isSafeInteger(expirationTime) ||
          (action === "enable" && expirationTime <= now)))
    )
      return;
    decode(auth, 22);
    const point = decode(p256dh, 87);
    if (point[0] !== 4) return;
    await crypto.subtle.importKey(
      "raw",
      point,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    return {
      action,
      subscription: { endpoint, keys: { auth, p256dh }, expirationTime },
    };
  } catch {
    return;
  }
}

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
    sql.exec(
      "CREATE TABLE IF NOT EXISTS devices(endpoint TEXT PRIMARY KEY, account TEXT, p256dh TEXT, auth TEXT, until INTEGER)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS deliveries(id TEXT, endpoint TEXT REFERENCES devices(endpoint) ON DELETE CASCADE, kind TEXT, expires INTEGER, attempts INTEGER, due INTEGER, PRIMARY KEY(id,endpoint))",
    );
    sql.exec("CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(due)");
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
      return new Response(null, { status: 409 });
    if (action === "disable") {
      if (old) this.sql.exec("DELETE FROM devices WHERE endpoint=?", endpoint);
      return Response.json({ enabled: false });
    }
    if (action === "status" && !old) return Response.json({ enabled: false });
    const until = Math.min(now + 90 * day, expirationTime ?? Infinity);
    if (old) {
      this.sql.exec(
        "UPDATE devices SET until=? WHERE endpoint=? AND until<?",
        until,
        endpoint,
        until - day,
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
        return new Response(null, { status: 429 });
      this.sql.exec(
        "INSERT INTO devices VALUES(?,?,?,?,?)",
        endpoint,
        account,
        p256dh,
        auth,
        until,
      );
    }
    return Response.json({ enabled: true });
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
              Math.ceil((expires - now) / 1000),
            );
            // An opt-out while encrypting cancels the pending delivery.
            if (
              !this.sql
                .exec(
                  "SELECT 1 FROM deliveries WHERE id=? AND endpoint=? AND expires>?",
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
              redirect: "error",
              signal: AbortSignal.timeout(4000),
            });
            status = response.status;
            await response.body?.cancel().catch(() => {});
          } catch {
            status = 503;
          }
        }
        if (status === 404 || status === 410) {
          this.sql.exec(
            "DELETE FROM devices WHERE endpoint=? AND auth=? AND p256dh=?",
            endpoint,
            auth,
            p256dh,
          );
        } else if (
          (status === 429 || status === 408 || status >= 500) &&
          attempts < 3
        ) {
          const retry = Date.now() + [5000, 30000, 120000][attempts];
          this.sql.exec(
            "UPDATE deliveries SET attempts=attempts+1,due=min(?,expires) WHERE id=? AND endpoint=?",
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
