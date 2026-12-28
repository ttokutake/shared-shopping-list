import { DurableObject } from "cloudflare:workers";
import { assets } from "../.worker/assets";
import { type Change, day, valid } from "../src/model.ts";
import { Store } from "./list.ts";

export class ShoppingList extends DurableObject {
  #store: Store;
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.#store = state.storage.transactionSync(
      () => new Store(state.storage.sql),
    );
  }
  async #schedule() {
    const next = this.#store.next();
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next + day);
  }
  async alarm() {
    this.#store.clean(Date.now());
    await this.#schedule();
  }
  async fetch(req: Request) {
    const { change, viewer } = (await req.json()) as {
      change?: Change;
      viewer: string;
    };
    const now = Date.now();
    if (change && !valid(change, now))
      return new Response(null, { status: 400 });
    const next = this.#store.next();
    if (change || (next !== null && next + day <= now)) {
      this.ctx.storage.transactionSync(() => {
        this.#store.clean(now);
        if (change) this.#store.apply(change, viewer, now);
      });
      await this.#schedule();
    }
    return Response.json({ now, viewer, items: this.#store.read(now) });
  }
}
interface Env {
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
  return members.find((m) => m.email.toLowerCase() === email?.toLowerCase())
    ?.name;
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
  const viewer = identify(
    env.HOUSEHOLD,
    (await ctx.access.getIdentity())?.email,
  );
  if (!viewer) return deny;
  const asset = assets.get(url.pathname);
  if (asset && req.method === "GET")
    return new Response(asset.body, {
      headers: { "content-type": asset.type },
    });
  if (url.pathname !== "/api/list") return new Response(null, { status: 404 });
  let change: Change | undefined;
  if (req.method === "POST") {
    if (
      req.headers.get("origin") !== url.origin ||
      req.headers.get("content-type") !== "application/json"
    )
      return deny;
    try {
      change = (await req.json()) as Change;
    } catch {
      return new Response(null, { status: 400 });
    }
    if ((change as Change & { owner?: string })?.owner !== viewer) return deny;
    if (!valid(change, Date.now())) return new Response(null, { status: 400 });
  } else if (req.method !== "GET") return deny;
  const list = env.LIST.get(env.LIST.idFromName("household"));
  return list.fetch("https://internal/", {
    method: "POST",
    body: JSON.stringify({ viewer, change }),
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
