import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { inspect } from "./bootstrap.mjs";
import { googleSelector } from "./google.mjs";
import { run } from "./run.mjs";

const sha = "f".repeat(64);
const account = "a".repeat(32);
const token = "synthetic-only-account-token";
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const emails = ["owner@example.invalid", "partner@example.invalid"];
const host = "shared-shopping-list.fixture.workers.dev";
const sibling = "supermarket-flyers.fixture.workers.dev";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const env = {
  GITHUB_REPOSITORY: "ttokutake/shared-shopping-list",
  GITHUB_WORKFLOW_REF:
    "ttokutake/shared-shopping-list/.github/workflows/access-bootstrap.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_ACTOR: "ttokutake",
  GITHUB_TRIGGERING_ACTOR: "ttokutake",
  GITHUB_REF_PROTECTED: "true",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: sha,
  GITHUB_WORKFLOW_SHA: sha,
  TRUSTED_MAIN: sha,
  CLOUDFLARE_ACCOUNT_ID: account,
  CLOUDFLARE_READ_TOKEN: token,
  ACCESS_ALLOWED_EMAILS_JSON: JSON.stringify(emails),
};
const root = `https://api.cloudflare.com/client/v4/accounts/${account}/`;
const workerPath = "workers/workers/shared-shopping-list";
const policyPath = `access/policies/${id(3)}`;
const page = "?page=1&per_page=50";
const appsPath = `access/apps${page}`;
const usagePath = `${policyPath}/usage${page}`;

function fixture() {
  const worker = {
    name: "shared-shopping-list",
    id: "b".repeat(32),
    subdomain: {
      enabled: true,
      previews_enabled: false,
      url: `https://${host}/`,
    },
  };
  const policy = {
    name: "The Tokutakes",
    id: id(3),
    decision: "allow",
    reusable: true,
    app_count: 2,
    include: emails.map((email) => ({ email: { email } })),
    require: [{ login_method: { id: id(4) } }],
    exclude: [],
    session_duration: "730h",
  };
  const apps = [host, sibling].map((uri, i) => ({
    id: id(i + 1),
    name: i ? "Sample flyers" : "Sample shopping",
    type: "self_hosted",
    aud: String(i + 1).repeat(64),
    destinations: [
      {
        type: "worker",
        worker_id: i ? "c".repeat(32) : worker.id,
        ...(i ? { uri } : {}),
      },
    ],
    allowed_idps: [id(4)],
    auto_redirect_to_identity: true,
    session_duration: i ? "168h" : "24h",
    policies: [{ id: id(3), precedence: 1, app_count: 2 }],
  }));
  const details = structuredClone(apps);
  const usage = {
    apps: apps.map(({ id, name }) => ({ id, name })).reverse(),
    cross_account: [],
  };
  const info = {
    page: 1,
    per_page: 50,
    count: 2,
    total_count: 2,
    total_pages: 1,
  };
  const trust = {
    googleSelector: googleSelector(account, id(4)),
    flyersHostHash: hash(sibling),
    flyersAppHours: 168,
    policyHours: 730,
    precedence: 1,
    approvedPair: null,
    flyersWorkerProof: null,
  };
  const calls = [];
  const table = new Map([
    [workerPath, { result: worker }],
    [appsPath, { result: apps, result_info: { ...info } }],
    [policyPath, { result: policy }],
    [usagePath, { result: usage, result_info: { ...info } }],
    ...details.map((row) => [`access/apps/${row.id}`, { result: row }]),
  ]);
  const request = async (url, options) => {
    calls.push({ url, options });
    const entry = table.get(url.slice(root.length));
    if (!entry) throw Error(token);
    if (typeof entry === "function") return entry();
    return Response.json({ errors: [], messages: [], success: true, ...entry });
  };
  return { worker, policy, apps, details, usage, trust, calls, request, table };
}
function checkCalls(f) {
  for (const { url, options } of f.calls) {
    assert.ok(url.startsWith(root) && f.table.has(url.slice(root.length)));
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.body, undefined);
    assert.ok(options.signal instanceof AbortSignal);
  }
}
const baseline = fixture();
const review = await inspect(env, baseline.request, baseline.trust);
assert.equal(review.stage, "PAIR_REVIEW_REQUIRED");
const pin = review.candidate;
assert.match(pin, /^[0-9a-f]{64}$/);
async function execute(f, overrides = {}, approvedPair = pin) {
  const output = [];
  const code = await run(
    { ...env, ...overrides },
    f.request,
    (s) => output.push(s),
    { ...f.trust, approvedPair },
  );
  const raw = output.join("\n");
  assert.match(
    raw,
    /^Access bootstrap: [A-Z_]+(?:\nShopping audience readable)?(?:\nReview fingerprint: [a-f0-9]{64})?$/,
  );
  for (const value of [
    token,
    ...emails,
    account,
    id(1),
    id(2),
    id(3),
    id(4),
    host,
    sibling,
    "Sample",
    ...baseline.apps.map((a) => a.aud),
  ])
    assert.ok(!raw.includes(value));
  checkCalls(f);
  return { code, stage: output[0].split(": ")[1] };
}
test("first observation never self-approves, exact approved pins succeed through the entry point", async () => {
  const f = fixture();
  assert.equal((await execute(f, {}, null)).stage, "PAIR_REVIEW_REQUIRED");
  assert.equal(f.calls.length, 6);
  assert.deepEqual(await execute(fixture()), {
    code: 0,
    stage: "PAIR_CONFIRMED",
  });
  assert.equal(
    (
      await execute(fixture(), {
        ACCESS_ALLOWED_EMAILS_JSON: JSON.stringify(emails.toReversed()),
      })
    ).code,
    0,
  );
});
test("only the exact trusted main workflow and valid inputs can make a request", async () => {
  for (const change of [
    { GITHUB_REPOSITORY: "fork/shared-shopping-list" },
    { GITHUB_REF: "refs/pull/1/merge" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_WORKFLOW_REF: "untrusted" },
    { GITHUB_ACTOR: "other" },
    { GITHUB_TRIGGERING_ACTOR: "other" },
    { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_WORKFLOW_SHA: "a".repeat(64) },
    { TRUSTED_MAIN: "a".repeat(64) },
    { RUNNER_DEBUG: "1" },
    { NODE_DEBUG: "http" },
    { NODE_OPTIONS: "--inspect" },
    { CLOUDFLARE_READ_TOKEN: "" },
    { CLOUDFLARE_ACCOUNT_ID: "x" },
    { ACCESS_ALLOWED_EMAILS_JSON: "[]" },
    { ACCESS_ALLOWED_EMAILS_JSON: "{" },
    {
      ACCESS_ALLOWED_EMAILS_JSON: JSON.stringify([
        emails[0],
        emails[0].toUpperCase(),
      ]),
    },
    ...["0".repeat(40), sha.slice(1), sha.toUpperCase()].map((value) => ({
      GITHUB_SHA: value,
      TRUSTED_MAIN: value,
      GITHUB_WORKFLOW_SHA: value,
    })),
  ]) {
    const f = fixture();
    assert.equal((await execute(f, change)).code, 1);
    assert.equal(f.calls.length, 0);
  }
});
test("a missing Flyers hostname requires independent metadata proof", async () => {
  const f = fixture();
  for (const rows of [f.apps, f.details]) delete rows[1].destinations[0].uri;
  assert.equal((await execute(f)).stage, "FLYERS_HOST_UNPROVEN");
  f.trust.flyersWorkerProof = hash(
    JSON.stringify(["flyers-host-v1", account, sibling, "c".repeat(32)]),
  );
  assert.equal((await execute(f)).code, 0);
  f.trust.flyersWorkerProof = hash("wrong");
  assert.equal((await execute(f)).code, 1);
});
test("policy missing an app, extra or replaced usage, permission filtering and pagination gaps stop", async () => {
  for (const mutate of [
    (f) => (f.policy.app_count = 1),
    (f) => (f.policy.app_count = 3),
    (f) => delete f.policy.app_count,
    (f) => f.usage.cross_account.push({ app_count: 1 }),
    (f) => delete f.usage.cross_account,
    (f) => (f.usage.apps[0].id = id(5)),
    (f) => (f.usage.apps[0].name = "mismatch"),
    (f) => (f.usage.apps[0] = f.usage.apps[1]),
    (f) => f.usage.apps.pop(),
    (f) => f.usage.apps.push({ id: id(5), name: "third" }),
    (f) => f.apps.pop(),
    (f) => f.apps.push({ ...f.apps[0], id: id(7) }),
    (f) => (f.table.get(appsPath).result_info.total_count = 3),
    (f) => (f.table.get(usagePath).result_info.total_pages = 2),
    (f) => (f.table.get(usagePath).result_info.page = 2),
    (f) => (f.table.get(usagePath).result_info.count = 0),
    ...[appsPath, usagePath].map((path) => (f) => {
      delete f.table.get(path).result_info;
      f.table.set(path.replace("page=1", "page=2"), () => {
        throw Error("missing second page");
      });
    }),
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal((await execute(f)).code, 1);
  }
});
test("without totals an empty second page is required for both lists", async () => {
  const f = fixture();
  for (const path of [appsPath, usagePath]) {
    delete f.table.get(path).result_info;
    f.table.set(path.replace("page=1", "page=2"), {
      result: path === appsPath ? [] : { apps: [], cross_account: [] },
    });
  }
  assert.equal((await execute(f)).code, 0);
  assert.equal(f.calls.length, 8);
});
test("unknown policy fields, extra methods, alias, expiration and hidden rule changes stop", async () => {
  for (const change of [
    { id: id(7) },
    { name: "other" },
    { decision: "bypass" },
    { reusable: false },
    { require: [] },
    { require: [{ login_method: { id: id(9) } }] },
    { exclude: [{}] },
    { approval_required: true },
    { unknown: true },
    { session_duration: "729h" },
    { session_duration: "0h" },
    { include: [{ everyone: {} }] },
    {
      include: [
        { email: { email: emails[0] } },
        { email: { email: emails[0] } },
      ],
    },
    {
      include: [
        { email: { email: emails[0] } },
        { email: { email: "other@example.invalid" } },
      ],
    },
    {
      include: [
        ...baseline.policy.include,
        { email_domain: { domain: "example.invalid" } },
      ],
    },
  ]) {
    const f = fixture();
    Object.assign(f.policy, change);
    assert.equal((await execute(f)).code, 1);
  }
});
test("reject changed names, IDs, hosts, durations and AUD even with matching list and detail", async () => {
  for (const mutate of [
    (f) => (f.worker.name = "other"),
    (f) => (f.worker.subdomain.enabled = false),
    (f) => (f.worker.subdomain.previews_enabled = true),
    (f) => (f.worker.subdomain.url = `https://${host}/other`),
    (f) =>
      (f.worker.subdomain.url =
        "https://shared-shopping-list.other.workers.dev/"),
    (f) => (f.worker.id = "d".repeat(32)),
    (f) => (f.trust.googleSelector = hash("other")),
    (f) => (f.details[0].aud = "e".repeat(64)),
    (f) => delete f.details[0].aud,
    (f) => (f.details[1].name = "unexpected"),
    (f) => (f.details[1].policies[0].app_count = 1),
    (f) => (f.details[0].policies[0].id = id(6)),
    (f) => f.details[1].allowed_idps.push(id(9)),
    (f) => (f.details[0].destinations[0].uri = "example.invalid"),
    (f) => (f.details[0].options_preflight_bypass = true),
    (f) => (f.details[1].allow_authenticate_via_warp = true),
    (f) => (f.details[0].some_unknown_field = true),
    (f) => f.details[0].policies.push({ id: id(9) }),
    (f) => (f.details[1].session_duration = "1h"),
    (f) => (f.details[0].auto_redirect_to_identity = false),
    (f) => {
      for (const rows of [f.apps, f.details])
        rows[1].destinations[0].uri = "other.invalid";
    },
    (f) => {
      for (const rows of [f.apps, f.details]) rows[0].aud = "2".repeat(64);
    },
    (f) => {
      for (const rows of [f.apps, f.details]) rows[0].aud = "a".repeat(64);
    },
    (f) => {
      for (const rows of [f.apps, f.details]) rows[0].session_duration = "1h";
    },
    (f) => {
      for (const rows of [f.apps, f.details]) rows[0].name = "changed";
      f.usage.apps[1].name = "changed";
    },
    (f) => {
      for (const rows of [f.apps, f.details])
        rows[1].destinations[0].worker_id = "d".repeat(32);
    },
    (f) => {
      for (const rows of [f.apps, f.details]) rows[0].policies[0].id = id(6);
      f.apps[1].policies[0].id = id(6);
      f.details[1].policies[0].id = id(6);
      f.policy.id = id(6);
      for (const key of [policyPath, usagePath])
        f.table.set(key.replace(id(3), id(6)), f.table.get(key));
    },
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal((await execute(f)).code, 1);
  }
});
test("denied scope is classified without echoing credentials, server errors or exception text", async () => {
  for (const path of fixture().table.keys()) {
    const f = fixture();
    f.table.set(path, () => new Response(token, { status: 403 }));
    assert.match((await execute(f)).stage, /_DENIED$/);
    assert.equal(f.calls.at(-1).url, root + path);
  }
  for (const error of [
    () => {
      throw Error(token);
    },
    () => new Response(token, { status: 302 }),
    () => new Response(token),
    () => Response.json({ success: false, errors: [token] }),
    () =>
      Response.json({
        success: true,
        errors: [],
        result: token.repeat(100000),
      }),
  ]) {
    const f = fixture();
    f.table.set(workerPath, error);
    assert.equal((await execute(f)).code, 1);
  }
});

test("audience availability is distinguishable before policy migration without revealing it", async () => {
  const f = fixture();
  f.policy.app_count = 1;
  assert.deepEqual(await inspect(env, f.request, f.trust), {
    ok: false,
    stage: "POLICY_COUNT",
    audReadable: true,
  });
  delete f.details[0].aud;
  assert.deepEqual(await inspect(env, f.request, f.trust), {
    ok: false,
    stage: "SHOPPING_AUD",
  });
  delete f.apps[0].aud;
  f.details[0].aud = baseline.details[0].aud;
  f.policy.app_count = 2;
  assert.equal((await execute(f)).code, 0);
});
test("unknown totals are followed to the end even across short pages", async () => {
  const f = fixture();
  for (const path of [appsPath, usagePath]) {
    const rows = path === appsPath ? f.apps : f.usage.apps;
    const wrap = (items) => ({
      result: path === appsPath ? items : { apps: items, cross_account: [] },
    });
    f.table.set(path, wrap(rows.slice(0, 1)));
    f.table.set(path.replace("page=1", "page=2"), wrap(rows.slice(1)));
    f.table.set(path.replace("page=1", "page=3"), wrap([]));
  }
  assert.equal((await execute(f)).code, 0);
  assert.equal(f.calls.length, 10);
});
test("policy owner and policy resolution must stay within the declared account", async () => {
  const f = fixture();
  f.policy.account_id = account;
  f.policy.policy_resolution_account_id = account;
  assert.equal((await execute(f)).code, 0);
  for (const key of ["account_id", "policy_resolution_account_id"]) {
    const g = fixture();
    g.policy[key] = "b".repeat(32);
    assert.equal((await execute(g)).stage, "POLICY_RULES");
  }
});
