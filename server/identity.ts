import { createHash } from "node:crypto";
import type { SyncKvStorage } from "@cloudflare/workers-types";
import { address, allowedEmails } from "./allowlist.ts";
import type { Pin } from "./schema.ts";

// Pin the verified pair to the application. Changing the AUD or either email
// must not silently reassign access or keep sending to previous recipients.
function digest(...values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("base64");
}
function binding(aud: string, emails: string[], index: number) {
  return digest("grant", aud, emails, index);
}
export function grants(aud: string, raw: unknown) {
  const emails = allowedEmails(raw);
  if (!aud || !emails) return;
  return emails.map((_, i) => binding(aud, emails, i));
}

// The browser gets a separate opaque account-switch guard. Neither it nor a
// supplied name grants access. Only the Worker can set the internal account.
export function identify(
  aud: string,
  raw: unknown,
  identity?: { email?: string; user_uuid?: string },
) {
  const emails = allowedEmails(raw);
  const email = address(identity?.email);
  if (!emails || !email || !emails.includes(email)) return;
  const uuid = identity?.user_uuid;
  if (
    typeof uuid !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      uuid,
    ) ||
    /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(uuid)
  )
    return;
  return {
    account: `uid:${digest("account", aud, uuid.toLowerCase())}`,
    owner: digest("browser", aud, uuid.toLowerCase()),
    binding: binding(aud, emails, emails.indexOf(email)),
  };
}

// One fixed-size authorization record in the same SQLite DO. No display names.
export class Household {
  private pins: Pin[];
  private grants: string[] | undefined;
  private kv: SyncKvStorage;
  constructor(kv: SyncKvStorage, current: string[] | undefined, pins: Pin[]) {
    this.kv = kv;
    this.grants = current;
    this.pins = pins;
  }
  current() {
    return (
      this.grants &&
      this.pins.every(
        (p) => p.binding === null || this.grants?.includes(p.binding),
      )
    );
  }
  accept(account: string, binding: string) {
    if (!this.current() || !this.grants?.includes(binding)) return false;
    const known = this.pins.find((p) => p.account === account);
    if (known?.binding) return known.binding === binding;
    if (
      this.pins.some((p) => p.binding === binding) ||
      (!known && (this.pins.length >= 2 || this.pins.some((p) => !p.binding)))
    )
      return false;
    const next = [
      ...this.pins.filter((p) => p !== known),
      { account, binding },
    ];
    this.kv.put("access", next);
    this.pins = next;
    return true;
  }
  partner(account: string) {
    return this.pins.find((p) => p.binding && p.account !== account)?.account;
  }
}
