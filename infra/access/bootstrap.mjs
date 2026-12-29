import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { allowedEmails } from "../../server/allowlist.ts";
import { checkBinding, one, text, unrelated, uuid } from "./bindings.mjs";
import { googleSelector } from "./google.mjs";
import trusted from "./trust.json" with { type: "json" };
import {
  checked,
  checkPolicyShape,
  checkSameOptions,
  seconds,
} from "./validation.mjs";

const hex32 = /^[a-f0-9]{32}$/;
const hex64 = /^[a-f0-9]{64}$/;
const shopping = "shared-shopping-list";
const flyers = "supermarket-flyers";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const fingerprint = (values) => digest(JSON.stringify(values));
const record = (value) =>
  !!value && Object.getPrototypeOf(value) === Object.prototype;
const unique = (values) => new Set(values).size === values.length;

function context(env) {
  checked(
    env.GITHUB_REPOSITORY === "ttokutake/shared-shopping-list" &&
      env.GITHUB_WORKFLOW_REF ===
        "ttokutake/shared-shopping-list/.github/workflows/access-bootstrap.yml@refs/heads/main" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_ACTOR === "ttokutake" &&
      env.GITHUB_TRIGGERING_ACTOR === "ttokutake" &&
      env.GITHUB_REF_PROTECTED === "true" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      text(env.GITHUB_SHA, hex64) &&
      env.GITHUB_SHA === env.TRUSTED_MAIN &&
      env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA &&
      env.RUNNER_DEBUG !== "1" &&
      !env.NODE_DEBUG &&
      !env.NODE_OPTIONS,
  );
}

async function readJson(response) {
  checked(
    response.status === 200 &&
      !response.redirected &&
      /^application\/json(?:;|$)/i.test(
        response.headers.get("content-type") ?? "",
      ),
  );
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "",
    size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    checked(size <= 2_097_152);
    body += decoder.decode(chunk, { stream: true });
  }
  const json = JSON.parse(body + decoder.decode());
  checked(
    record(json) &&
      json.success === true &&
      equal(json.errors, []) &&
      (!Object.hasOwn(json, "messages") || equal(json.messages, [])),
  );
  return json;
}

// Only static paths, validated policy and application UUIDs and bounded page
// numbers enter the URL. No API-provided URLs, cursors or redirects are followed.
function reader(account, token, request, progress) {
  return async (stage, path) => {
    progress.stage = stage;
    const response = await request(
      `https://api.cloudflare.com/client/v4/accounts/${account}/${path}`,
      {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      },
    );
    if ([401, 403].includes(response.status))
      progress.stage = `${stage}_DENIED`;
    if (response.status === 404) progress.stage = `${stage}_NOT_FOUND`;
    return readJson(response);
  };
}

async function pages(get, stage, path, usage = false) {
  const rows = [];
  let total;
  for (let page = 1; page <= 5; page++) {
    const { result, result_info: info = {} } = await get(
      stage,
      `${path}?page=${page}&per_page=50`,
    );
    if (usage)
      checked(
        record(result) &&
          equal(Object.keys(result).sort(), ["apps", "cross_account"]) &&
          equal(result.cross_account, []),
      );
    const data = usage ? result.apps : result;
    checked(
      Array.isArray(data) &&
        data.length <= 50 &&
        record(info) &&
        Object.keys(info).every((k) =>
          ["page", "per_page", "count", "total_count", "total_pages"].includes(
            k,
          ),
        ) &&
        (info.page === undefined || info.page === page) &&
        (info.per_page === undefined || info.per_page === 50) &&
        (info.count === undefined || info.count === data.length),
    );
    if (info.total_count !== undefined) {
      checked(
        Number.isSafeInteger(info.total_count) &&
          info.total_count >= 0 &&
          info.total_count <= 250 &&
          (total === undefined || total === info.total_count),
      );
      total = info.total_count;
    }
    if (info.total_pages !== undefined)
      checked(
        total !== undefined && info.total_pages === Math.ceil(total / 50),
      );
    rows.push(...data);
    checked(
      rows.every((r) => record(r) && text(r.id, uuid)) &&
        unique(rows.map((r) => r.id.toLowerCase())),
    );
    if (total !== undefined) {
      checked(rows.length <= total);
      if (rows.length === total) return rows;
      checked(data.length === 50);
    } else {
      if (!data.length) return rows;
    }
  }
  throw Error("Pagination incomplete");
}

function workerMetadata(worker, trust) {
  checked(
    record(worker) &&
      worker.name === shopping &&
      text(worker.id, hex32) &&
      worker.subdomain?.enabled === true &&
      worker.subdomain.previews_enabled === false,
  );
  const url = worker.subdomain.url;
  const host = new URL(url).hostname;
  const prefix = `${shopping}.`;
  checked(
    host.startsWith(prefix) &&
      (url === `https://${host}` || url === `https://${host}/`) &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(
        host.slice(prefix.length),
      ),
  );
  const sibling = `${flyers}.${host.slice(prefix.length)}`;
  checked(digest(sibling) === trust.flyersHostHash);
  return [host, sibling];
}

function policyRules(policy, id, google, emails, trust, account) {
  checkPolicyShape(policy, account);
  checked(
    policy.id === id &&
      policy.name === "The Tokutakes" &&
      policy.reusable === true &&
      policy.decision === "allow" &&
      equal(policy.require, [{ login_method: { id: google } }]) &&
      equal(policy.exclude, []) &&
      seconds(policy.session_duration) === trust.policyHours * 3600,
  );
  const expected = emails.map((email) => ({ email: { email } }));
  checked(
    equal(policy.include, expected) ||
      equal(policy.include, expected.toReversed()),
  );
}

function member(app, detail, policy, google, host, env, trust) {
  const worker = one(app.destinations)?.worker_id;
  checked(
    text(worker, hex32) &&
      text(app.name, /^[^\p{C}\p{Z}][^\p{C}]{0,253}$/u) &&
      app.name === app.name.trim() &&
      seconds(app.session_duration),
  );
  const expected = {
    application_id: app.id,
    hostname: host,
    worker_id: worker,
    app_name: app.name,
    policy_id: policy.id,
    google_idp_id: google,
    precedence: trust.precedence,
    auto_redirect: true,
    session_duration: app.session_duration,
  };
  for (const row of [app, detail]) checkBinding(row, policy, expected, env);
  checkSameOptions(app, detail);
  checked(
    equal(app.destinations, detail.destinations) &&
      equal(app.self_hosted_domains, detail.self_hosted_domains),
  );
  return [host, app.name, app.id, worker, app.session_duration];
}

// Return only fixed reason codes and a non-credential digest for comparison.
// A candidate alone is never a trusted declaration. Do not return the AUD,
// emails, response body, credential, exception message or arbitrary API fields.
export async function inspect(env, request, trust = trusted) {
  const progress = { stage: "CONTEXT" };
  try {
    context(env);
    progress.stage = "INPUT";
    const account = env.CLOUDFLARE_ACCOUNT_ID,
      token = env.CLOUDFLARE_READ_TOKEN;
    const emails = allowedEmails(env.ACCESS_ALLOWED_EMAILS_JSON);
    checked(
      text(account, hex32) &&
        text(token, /^[!-~]{20,1024}$/) &&
        emails &&
        text(trust.googleSelector, hex64) &&
        text(trust.flyersHostHash, hex64) &&
        [trust.policyHours, trust.flyersAppHours].every(
          (n) => Number.isInteger(n) && n > 0 && n <= 744,
        ) &&
        trust.precedence === 1,
    );
    const get = reader(account, token, request, progress);
    const { result: worker } = await get(
      "WORKER_READ",
      `workers/workers/${shopping}`,
    );
    progress.stage = "WORKER_METADATA";
    const hosts = workerMetadata(worker, trust);
    const apps = await pages(get, "APP_LIST", "access/apps");
    progress.stage = "SHOPPING_BINDING";
    const own = one(
      apps.filter((a) =>
        a.destinations?.some(
          (d) => d.type === "worker" && d.worker_id === worker.id,
        ),
      ),
    );
    checked(own);
    // Learn if the bound application's audience is readable even if the
    // policy is not yet shared. This is not a grant to use that audience.
    const { result: shoppingDetail } = await get(
      "SHOPPING_READ",
      `access/apps/${own.id}`,
    );
    progress.stage = "SHOPPING_AUD";
    checked(
      own.type === "self_hosted" &&
        shoppingDetail.type === own.type &&
        shoppingDetail.id === own.id &&
        shoppingDetail.name === own.name &&
        one(own.destinations)?.worker_id === worker.id &&
        equal(shoppingDetail.destinations, own.destinations) &&
        text(shoppingDetail.aud, hex64) &&
        (!Object.hasOwn(own, "aud") || shoppingDetail.aud === own.aud),
    );
    progress.audReadable = true;
    progress.stage = "SHOPPING_POLICY";
    const id = one(own.policies)?.id;
    const google = one(own.allowed_idps);
    checked(
      text(id, uuid) &&
        text(google, uuid) &&
        google === google.toLowerCase() &&
        googleSelector(account, google) === trust.googleSelector,
    );
    const { result: policy } = await get(
      "POLICY_READ",
      `access/policies/${id}`,
    );
    progress.stage = "POLICY_RULES";
    policyRules(policy, id, google, emails, trust, account);
    progress.stage = "POLICY_COUNT";
    checked(policy.app_count === 2);
    const usage = await pages(
      get,
      "POLICY_USAGE",
      `access/policies/${id}/usage`,
      true,
    );
    progress.stage = "POLICY_TARGETS";
    const attached = apps.filter((a) => a.policies?.some((p) => p.id === id));
    const other = one(attached.filter((a) => a.id !== own.id));
    checked(
      other &&
        attached.length === 2 &&
        usage.length === 2 &&
        attached.every((a) =>
          usage.some((u) => u.id === a.id && u.name === a.name),
        ),
    );
    const target = [own, other];
    checked(
      unique(target.map((a) => a.name)) &&
        unique(target.map((a) => one(a.destinations)?.worker_id)),
    );
    const workerIds = new Set(
      target.map((a) => one(a.destinations)?.worker_id),
    );
    for (const app of apps.filter((a) => !target.includes(a))) {
      const e = { policy_id: id, hostname: hosts[0] };
      checked(unrelated(app, e, account, workerIds));
      if (!one(app.destinations)?.worker_id)
        checked(
          unrelated(app, { ...e, hostname: hosts[1] }, account, workerIds),
        );
    }
    const evidence = [],
      auds = [];
    for (const [i, app] of target.entries()) {
      const role = i === 0 ? "SHOPPING" : "FLYERS";
      const { result: detail } =
        i === 0
          ? { result: shoppingDetail }
          : await get(`${role}_READ`, `access/apps/${app.id}`);
      progress.stage = `${role}_DETAIL`;
      evidence.push(
        member(app, detail, policy, google, hosts[i], account, trust),
      );
      progress.stage = `${role}_AUD`;
      checked(
        text(detail.aud, hex64) &&
          (!Object.hasOwn(app, "aud") || detail.aud === app.aud),
      );
      auds.push(detail.aud);
    }
    progress.stage = "AUD_COLLISION";
    checked(unique(auds));
    progress.stage = "FLYERS_DURATION";
    checked(seconds(other.session_duration) === trust.flyersAppHours * 3600);
    const proof = fingerprint([
      "flyers-host-v1",
      account,
      hosts[1],
      evidence[1][3],
    ]);
    const explicit =
      equal(other.self_hosted_domains, [hosts[1]]) ||
      one(other.destinations)?.uri === hosts[1];
    // If Access only returns a Worker ID, an independently reviewed Flyers
    // metadata proof is required. No second Worker's API token is requested.
    const candidate = fingerprint([
      "pair-v1",
      account,
      evidence,
      id,
      policy.session_duration,
      google,
      auds,
    ]);
    if (!explicit && proof !== trust.flyersWorkerProof)
      return { ok: false, stage: "FLYERS_HOST_UNPROVEN", candidate };
    if (trust.approvedPair === null)
      return { ok: false, stage: "PAIR_REVIEW_REQUIRED", candidate };
    progress.stage = "PAIR_MISMATCH";
    checked(
      text(trust.approvedPair, hex64) && candidate === trust.approvedPair,
    );
    return { ok: true, stage: "PAIR_CONFIRMED" };
  } catch {
    return { ok: false, ...progress };
  }
}
