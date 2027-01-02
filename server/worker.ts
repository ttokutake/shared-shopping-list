import { createHash } from "node:crypto";
import { assets } from "../.worker/assets";
import { type Change, valid } from "../src/model.ts";
import { serveListing } from "./flyers/worker.ts";
import { identify } from "./identity.ts";
import type { ListEnv, ListRequest } from "./shopping-list.ts";
import { type Registration, validate } from "./subscription.ts";

export { ShoppingList } from "./shopping-list.ts";

interface Env extends ListEnv {
  LIST: DurableObjectNamespace;
}
function secure(res: Response, immutable = false, etag?: string) {
  const headers = new Headers(res.headers);
  headers.set(
    "cache-control",
    immutable && res.status === 200
      ? "private, max-age=31536000, immutable"
      : "private, no-store",
  );
  if (etag) {
    headers.set("Cache-Control", "private, no-cache, must-revalidate");
    headers.set("ETag", `W/${etag}`);
  }
  headers.set("x-content-type-options", "nosniff");
  headers.set(
    "content-security-policy",
    "default-src 'self'; img-src 'self' data: https://content.hatobase.jp/flyer_details/ https://yap-pd.yaoko-net.com/assets/flyer/ https://ct.sundrug.co.jp/sd/store/pdf/; frame-src https://www.mirainochirashi.net/shellgarden/ https://inageya-web.net; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'",
  );
  headers.set("referrer-policy", "no-referrer");
  return new Response(res.body, { status: res.status, headers });
}
// ローカル DB を含め、元の値を使う既存のバインディングは維持する。
// 本番の固定値と照合できるのは認証済みの audience のダイジェストだけ。
function matchesAudience(expected: string, actual: unknown) {
  if (!expected || typeof actual !== "string" || !actual) return false;
  if (!expected.startsWith("sha256:")) return actual === expected;
  return (
    /^[a-f0-9]{64}$/.test(actual) &&
    `sha256:${createHash("sha256").update(actual).digest("hex")}` === expected
  );
}
async function handle(req: Request, env: Env, ctx: ExecutionContext) {
  const url = new URL(req.url);
  const deny = new Response(null, { status: 403 });
  if (
    url.protocol !== "https:" ||
    !ctx.access ||
    !matchesAudience(env.ACCESS_AUD, ctx.access.aud) ||
    url.search
  )
    return deny;
  const identity = identify(
    env.ACCESS_AUD,
    env.ACCESS_ALLOWED_EMAILS_JSON,
    await ctx.access.getIdentity(),
  );
  if (!identity) return deny;
  if (url.pathname === "/" && req.method === "HEAD") return new Response(null);
  if (url.pathname.startsWith("/listing/")) return serveListing(req);
  const asset = assets.get(url.pathname);
  if (asset && req.method === "GET") return asset;
  const push = url.pathname === "/api/push";
  if (!push && url.pathname !== "/api/list")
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
    if (push) {
      registration = await validate(input, Date.now());
      if (!registration) return new Response(null, { status: 400 });
    } else {
      // 旧版を開いたままのタブは追加者名を送れない。直近の購入記録から
      // 名前を推測せず、再読み込みを求める。
      if ("kind" in input && input.kind === "add" && !("author" in input))
        return deny;
      if (!valid(input, Date.now())) return new Response(null, { status: 400 });
      change = input;
    }
  } else if (req.method !== "GET" || push) return deny;
  const list = env.LIST.get(env.LIST.idFromName("household"));
  return list.fetch("https://internal/", {
    method: "POST",
    body: JSON.stringify({
      ...identity,
      change,
      registration,
    } satisfies ListRequest),
  });
}
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    try {
      const result = await handle(req, env, ctx);
      if (result instanceof Response) return secure(result);
      const { type, body, immutable, etag } = result;
      const condition = req.headers.get("If-None-Match");
      if (
        etag &&
        (condition === "*" ||
          condition
            ?.split(",")
            .some((tag) => tag.trim().replace(/^W\//, "") === etag))
      )
        return secure(new Response(null, { status: 304 }), false, etag);
      return secure(
        new Response(
          type === "image/png"
            ? Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
            : body,
          { headers: { "content-type": type } },
        ),
        immutable,
        etag,
      );
    } catch {
      return secure(new Response(null, { status: 503 }));
    }
  },
};
