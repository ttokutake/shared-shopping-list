import { DurableObject } from "cloudflare:workers";
import { assets } from "../.worker/assets";
import { type Change, purchaseRetention, valid } from "../src/model.ts";
import { Store } from "./list.ts";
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
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.#sender = sender(env);
    this.#push = state.storage.transactionSync(
      () => new PushQueue(state.storage.sql),
    );
    this.#store = state.storage.transactionSync(
      () => new Store(state.storage.sql),
    );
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
  async alarm() {
    const now = Date.now();
    this.#store.clean(now);
    this.#push.clean(now);
    if (this.transport) await this.#push.drain(this.transport, now);
    else this.ctx.storage.sql.exec("DELETE FROM deliveries");
    await this.#schedule();
  }
  async fetch(req: Request) {
    const { change, viewer, registration, account, recipient } =
      (await req.json()) as {
        change?: Change;
        registration?: Registration;
        account: string;
        recipient: string;
        viewer: string;
      };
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
          this.#store.apply(change, viewer, now) &&
          change.kind !== "undo" &&
          this.transport
        )
          this.#push.enqueue(change.kind, recipient, now);
      });
      await this.#schedule();
    }
    return Response.json({
      now,
      viewer,
      items: this.#store.read(now),
      pushKey: this.transport?.publicKey,
    });
  }
}
interface Env extends PushConfig {
  LIST: DurableObjectNamespace;
  HOUSEHOLD: string;
  ACCESS_AUD: string;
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
function identify(config: string, email?: string) {
  const members: { email: string; name: string }[] = JSON.parse(config);
  if (
    !Array.isArray(members) ||
    members.length !== 2 ||
    !members.every(
      (m) =>
        typeof m.email === "string" &&
        /^[^\s@]+@[^\s@]+$/.test(m.email) &&
        typeof m.name === "string" &&
        m.name.trim() &&
        m.name.length <= 24,
    ) ||
    members[0].email.toLowerCase() === members[1].email.toLowerCase() ||
    members[0].name.trim() === members[1].name.trim()
  )
    return;
  const user = members.find(
    (m) => m.email.toLowerCase() === email?.toLowerCase(),
  );
  if (user)
    return {
      viewer: user.name,
      account: user.email,
      recipient: (members[0] === user ? members[1] : members[0]).email,
    };
}
async function accountId(email: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(email.toLowerCase()),
  );
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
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
    env.HOUSEHOLD,
    (await ctx.access.getIdentity())?.email,
  );
  if (!identity) return deny;
  const { viewer } = identity;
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
  if (!push && url.pathname !== "/api/list")
    return new Response(null, { status: 404 });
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
      input.owner !== viewer
    )
      return deny;
    if (push) {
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
      viewer,
      change,
      registration,
      account: registration ? await accountId(identity.account) : undefined,
      recipient: change ? await accountId(identity.recipient) : undefined,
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
