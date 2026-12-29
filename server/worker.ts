import { DurableObject } from "cloudflare:workers";
import { assets } from "../.worker/assets";
import {
  type Change,
  type ProfileChange,
  purchaseRetention,
  valid,
} from "../src/model.ts";
import { Store } from "./list.ts";
import { conflicts, grants, identify, profileChange } from "./profiles.ts";
import {
  PushQueue,
  type Registration,
  type Transport,
  validate,
} from "./push.ts";
import { type PushConfig, sender } from "./transport.ts";

export class ShoppingList extends DurableObject<Env> {
  #sender: Transport | undefined;
  protected get transport(): Transport | undefined {
    return this.#sender;
  }
  #push: PushQueue;
  #store: Store;
  #grants: string[] | undefined;
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.#sender = sender(env);
    this.#grants = grants(env.ACCESS_AUD, env.ACCESS_ALLOWED_EMAILS_JSON);
    this.#push = state.storage.transactionSync(
      () => new PushQueue(state.storage.sql),
    );
    this.#store = state.storage.transactionSync(() => {
      const sql = state.storage.sql;
      const store = new Store(sql);
      // Old endpoint owners were email hashes. Don't deliver queued messages or
      // transfer ownership on a name match. Old bindings expire normally.
      sql.exec(
        "DELETE FROM deliveries WHERE endpoint IN (SELECT endpoint FROM devices WHERE account NOT IN (SELECT account FROM profiles WHERE binding IS NOT NULL))",
      );
      return store;
    });
  }
  async #schedule() {
    const next = this.#store.next();
    const target = Math.min(
      next === null ? Infinity : next + purchaseRetention,
      this.#push.next() ?? Infinity,
    );
    if (!Number.isFinite(target)) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(target);
  }
  #currentPair(members = this.#store.profiles.members()) {
    const current = this.#grants;
    return (
      current &&
      members.every((m) => m.binding === null || current.includes(m.binding))
    );
  }
  async alarm() {
    const now = Date.now();
    this.#store.clean(now);
    this.#push.clean(now);
    if (this.transport && this.#currentPair())
      await this.#push.drain(this.transport, now);
    else this.ctx.storage.sql.exec("DELETE FROM deliveries");
    await this.#schedule();
  }
  async fetch(req: Request) {
    const { change, registration, account, owner, binding, profile, update } =
      (await req.json()) as {
        change?: Change;
        registration?: Registration;
        account: string;
        binding: string;
        owner: string;
        profile: boolean;
        update?: ProfileChange;
      };
    const profiles = this.#store.profiles;
    const members = profiles.members();
    if (!this.#grants?.includes(binding) || !this.#currentPair(members))
      return new Response(null, { status: 403 });
    if (update)
      return this.ctx.storage.transactionSync(() =>
        profiles.save(account, binding, update),
      );
    const member = members.find((m) => m.account === account);
    if (conflicts(members, account, binding))
      return new Response(null, { status: 403 });
    if (
      (!member && members.length >= 2) ||
      (!member?.binding && (registration || change))
    )
      return new Response(null, { status: 403 });
    const info = {
      owner,
      viewer: member?.binding ? member.name : null,
      revision: member?.revision ?? 0,
    };
    if (profile || !member?.binding)
      return Response.json(info, { status: profile ? 200 : 428 });
    const recipient = members.find(
      (m) => m.binding && m.account !== account,
    )?.account;
    const now = Date.now();
    if (registration) {
      if (!this.transport) return new Response(null, { status: 503 });
      const response = this.ctx.storage.transactionSync(() =>
        this.#push.register(registration, account, now),
      );
      await this.#schedule();
      return response;
    }
    if (change && !valid(change, now))
      return new Response(null, { status: 400 });
    const next = this.#store.next();
    if (change || (next !== null && next + purchaseRetention <= now)) {
      this.ctx.storage.transactionSync(() => {
        this.#store.clean(now);
        if (
          change &&
          this.#store.apply(change, account, now) &&
          change.kind !== "undo" &&
          recipient &&
          this.transport
        )
          this.#push.enqueue(change.kind, recipient, now);
      });
      await this.#schedule();
    }
    return Response.json({
      now,
      ...info,
      items: this.#store.read(now),
      pushKey: this.transport?.publicKey,
    });
  }
}
interface Env extends PushConfig {
  LIST: DurableObjectNamespace;
  ACCESS_AUD: string;
  ACCESS_ALLOWED_EMAILS_JSON?: string;
}
function secure(res: Response) {
  const headers = new Headers(res.headers);
  headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set(
    "content-security-policy",
    "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'",
  );
  headers.set("referrer-policy", "no-referrer");
  return new Response(res.body, { status: res.status, headers });
}
async function handle(req: Request, env: Env, ctx: ExecutionContext) {
  const url = new URL(req.url);
  const deny = new Response(null, { status: 403 });
  if (
    url.protocol !== "https:" ||
    !env.ACCESS_AUD ||
    ctx.access?.aud !== env.ACCESS_AUD ||
    url.search
  )
    return deny;
  const identity = identify(
    env.ACCESS_AUD,
    env.ACCESS_ALLOWED_EMAILS_JSON,
    await ctx.access.getIdentity(),
  );
  if (!identity) return deny;
  const asset = assets.get(url.pathname);
  if (asset && req.method === "GET")
    return new Response(
      asset.type === "image/png"
        ? Uint8Array.from(atob(asset.body), (c) => c.charCodeAt(0))
        : asset.body,
      {
        headers: { "content-type": asset.type },
      },
    );
  const push = url.pathname === "/api/push";
  const profile = url.pathname === "/api/profile";
  let update: ProfileChange | undefined;
  if (!profile && !push && url.pathname !== "/api/list")
    return new Response(null, { status: 404 });
  if (req.headers.has("origin") && req.headers.get("origin") !== url.origin)
    return deny;
  let change: Change | undefined;
  let registration: Registration | undefined;
  if (req.method === "POST") {
    if (
      req.headers.get("origin") !== url.origin ||
      req.headers.get("content-type") !== "application/json"
    )
      return deny;
    let input: unknown;
    try {
      const raw = await req.text();
      if (raw.length > 4096) return new Response(null, { status: 413 });
      input = JSON.parse(raw);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (
      !input ||
      typeof input !== "object" ||
      !("owner" in input) ||
      input.owner !== identity.owner
    )
      return deny;
    if (profile) {
      update = profileChange(input);
      if (!update) return new Response(null, { status: 400 });
    } else if (push) {
      registration = await validate(input, Date.now());
      if (!registration) return new Response(null, { status: 400 });
    } else {
      if (!valid(input, Date.now())) return new Response(null, { status: 400 });
      change = input;
    }
  } else if (req.method !== "GET" || push) return deny;
  const list = env.LIST.get(env.LIST.idFromName("household"));
  return list.fetch("https://internal/", {
    method: "POST",
    body: JSON.stringify({
      ...identity,
      profile,
      update,
      change,
      registration,
    }),
  });
}
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    try {
      return secure(await handle(req, env, ctx));
    } catch {
      return secure(new Response(null, { status: 503 }));
    }
  },
};
