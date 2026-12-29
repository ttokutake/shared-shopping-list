import { createHash } from "node:crypto";
import type { SqlStorage } from "@cloudflare/workers-types";
import type { ProfileChange } from "../src/model.ts";
import { address, allowedEmails } from "./allowlist.ts";

// Pin the verified pair to the application. Changing the AUD or either email
// must not silently reassign profiles or keep sending to previous recipients.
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

export function profileChange(
  input: Record<string, unknown>,
): ProfileChange | undefined {
  const { name, revision } = input;
  if (
    Object.keys(input).length !== 3 ||
    typeof name !== "string" ||
    name.length > 24 ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    return;
  const normalized = name.normalize("NFKC").trim();
  if (
    !normalized ||
    normalized.length > 24 ||
    normalized.includes("@") ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ||
    !/[^\p{Default_Ignorable_Code_Point}\s]/u.test(normalized)
  )
    return;
  return { name: normalized, revision };
}
type Member = {
  binding: string | null;
  account: string;
  name: string;
  revision: number;
};
// A known account must keep the same grant, and a known grant must keep
// the same account. Deny a reassigned email even if a slot remains open.
export function conflicts(members: Member[], account: string, binding: string) {
  // An unbound prototype record can only be confirmed by its original UUID.
  if (
    !members.some((m) => m.account === account) &&
    members.some((m) => m.binding === null)
  )
    return true;
  return members.some(
    (m) =>
      m.binding !== null && (m.account === account) !== (m.binding === binding),
  );
}

export class Profiles {
  private sql: SqlStorage;
  constructor(sql: SqlStorage) {
    this.sql = sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS profiles(account TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, slot INTEGER NOT NULL UNIQUE CHECK(slot IN (1,2)))",
    );
    if (
      !sql
        .exec<{ name: string }>("PRAGMA table_info(profiles)")
        .toArray()
        .some((c) => c.name === "binding")
    )
      sql.exec("ALTER TABLE profiles ADD COLUMN binding TEXT");
    sql.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS profile_binding ON profiles(binding)",
    );
  }
  members() {
    return this.sql
      .exec<Member>("SELECT account,name,revision,binding FROM profiles")
      .toArray();
  }
  // Called inside one synchronous storage transaction, including the count.
  save(account: string, binding: string, change: ProfileChange) {
    const members = this.members();
    const member = members.find((m) => m.account === account);
    if (
      (!member && members.length >= 2) ||
      conflicts(members, account, binding)
    )
      return new Response(null, { status: 403 });
    const { name, revision } = change;
    if (
      member?.binding === binding &&
      member.name === name &&
      (revision === member.revision || revision === member.revision - 1)
    )
      return Response.json({ saved: true });
    if ((member?.revision ?? 0) !== revision)
      return new Response(null, { status: 412 });
    if (
      members.some(
        (m) =>
          m.account !== account && m.name.toLowerCase() === name.toLowerCase(),
      )
    )
      return new Response(null, { status: 409 });
    if (member)
      this.sql.exec(
        "UPDATE profiles SET name=?,binding=?,revision=revision+1 WHERE account=?",
        name,
        binding,
        account,
      );
    else
      this.sql.exec(
        "INSERT INTO profiles(account,name,revision,slot,binding) VALUES(?,?,1,?,?)",
        account,
        name,
        members.length + 1,
        binding,
      );
    return Response.json({ saved: true });
  }
}
