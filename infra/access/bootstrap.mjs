import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { checkBinding, one, text, uuid } from "./bindings.mjs";
import { googleSelector } from "./google.mjs";
import trusted from "./trust.json" with { type: "json" };
import { checked, checkSameOptions, seconds } from "./validation.mjs";

const hex32 = /^[a-f0-9]{32}$/;
const hex64 = /^[a-f0-9]{64}$/;
const shopping = "shared-shopping-list";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const fingerprint = (values) => digest(JSON.stringify(values));
const record = (value) =>
  !!value && Object.getPrototypeOf(value) === Object.prototype;
const unique = (values) => new Set(values).size === values.length;

export function context(env) {
  const push = env.GITHUB_EVENT_NAME === "push";
  const workflow = push ? "ci" : "access-bootstrap";
  checked(
    env.GITHUB_REPOSITORY === "ttokutake/shared-shopping-list" &&
      env.GITHUB_WORKFLOW_REF ===
        `ttokutake/shared-shopping-list/.github/workflows/${workflow}.yml@refs/heads/main` &&
      (push
        ? env.GITHUB_REPOSITORY_ID === "1515280454"
        : ["schedule", "workflow_run"].includes(env.GITHUB_EVENT_NAME) ||
          (env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
            env.GITHUB_ACTOR === "ttokutake" &&
            env.GITHUB_TRIGGERING_ACTOR === "ttokutake")) &&
      env.GITHUB_REF === "refs/heads/main" &&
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

// Bind the two job outputs to this account, attempt, commit and tested files.
// Only the protected CI workflow can provide these values via needs.audit.
export function releaseScope(env, audience) {
  context(env);
  checked(
    env.GITHUB_EVENT_NAME === "push" &&
      text(env.GITHUB_RUN_ID, /^[1-9][0-9]+$/) &&
      text(env.CLOUDFLARE_ACCOUNT_ID, hex32) &&
      text(env.MANIFEST, hex64) &&
      text(audience, hex64),
  );
  return fingerprint([
    env.GITHUB_RUN_ID,
    env.GITHUB_SHA,
    env.CLOUDFLARE_ACCOUNT_ID,
    env.MANIFEST,
    audience,
  ]);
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

async function pages(get, stage, path) {
  const rows = [];
  let total;
  for (let page = 1; page <= 5; page++) {
    const { result, result_info: info = {} } = await get(
      stage,
      `${path}?page=${page}&per_page=50`,
    );
    const data = result;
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
  checked(digest(host) === trust.hostHash);
  return host;
}

// The public login check never forwards API credentials or follows redirects.
async function login(host, request) {
  const response = await request(`https://${host}/`, {
    method: "GET",
    redirect: "manual",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  await response.body?.cancel();
  const location = new URL(response.headers.get("location"));
  checked(
    !response.redirected &&
      [302, 303, 307, 308].includes(response.status) &&
      location.protocol === "https:" &&
      !location.username &&
      !location.password &&
      !location.port &&
      /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(location.hostname) &&
      location.pathname.startsWith("/cdn-cgi/access/login/"),
  );
}

function member(app, detail, id, google, host, account, trust) {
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
    policy_id: id,
    google_idp_id: google,
    precedence: trust.precedence,
    auto_redirect: true,
    session_duration: app.session_duration,
  };
  for (const row of [app, detail]) checkBinding(row, expected, account);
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
    checked(
      text(account, hex32) &&
        text(token, /^[!-~]{20,1024}$/) &&
        text(trust.googleSelector, hex64) &&
        text(trust.hostHash, hex64) &&
        trust.precedence === 1,
    );
    progress.stage = "PIN_STATE";
    const initial = trust.policyTag === null && trust.appPin === null;
    checked(
      (initial && env.GITHUB_EVENT_NAME === "workflow_dispatch") ||
        (text(trust.policyTag, hex64) && text(trust.appPin, hex64)),
    );
    const get = reader(account, token, request, progress);
    const { result: worker } = await get(
      "WORKER_READ",
      `workers/workers/${shopping}`,
    );
    progress.stage = "WORKER_METADATA";
    const host = workerMetadata(worker, trust);
    const apps = await pages(get, "APP_LIST", "access/apps");
    progress.stage = "SHOPPING_BINDING";
    const own = one(apps);
    checked(own && one(own.destinations)?.worker_id === worker.id);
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
    const policyTag = fingerprint(["access-policy-v1", account, id]);
    if (!initial) checked(policyTag === trust.policyTag);
    progress.stage = "APP_SETTINGS";
    const identity = member(
      own,
      shoppingDetail,
      id,
      google,
      host,
      account,
      trust,
    );
    const appPin = fingerprint([
      "shopping-app-v1",
      account,
      identity,
      shoppingDetail.aud,
    ]);
    progress.stage = "APP_PIN";
    if (!initial) checked(appPin === trust.appPin);
    progress.stage = "PUBLIC_LOGIN";
    await login(host, request);
    if (initial) {
      // The token's independently reviewed scope is one Individual Access Policy.
      // Never enumerate policies or use rules, counts or usage to infer identity.
      const { result: policy } = await get(
        "INITIAL_POLICY_READ",
        `access/policies/${id}`,
      );
      progress.stage = "INITIAL_POLICY_IDENTITY";
      checked(
        record(policy) &&
          policy.id === id &&
          policy.name === "The Tokutakes" &&
          (policy.uid === undefined || policy.uid === id) &&
          (policy.account_id === undefined || policy.account_id === account),
      );
      return {
        ok: false,
        stage: "REVIEW_REQUIRED",
        policyTag,
        appPin,
        duration: seconds(own.session_duration),
      };
    }
    return {
      ok: true,
      stage: "OWN_BINDING_OK",
      audience: digest(shoppingDetail.aud),
    };
  } catch {
    return { ok: false, ...progress };
  }
}
