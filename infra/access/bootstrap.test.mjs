import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { googleSelector } from "./google.mjs";
import { run } from "./run.mjs";

const sha = "f".repeat(64);
const account = "a".repeat(32);
const token = "synthetic-only-account-token";
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const host = "shared-shopping-list.fixture.workers.dev";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const env = {
  GITHUB_REPOSITORY: "ttokutake/shared-shopping-list",
  GITHUB_WORKFLOW_REF:
    "ttokutake/shared-shopping-list/.github/workflows/access-audit.yml@refs/heads/main",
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
};
const root = `https://api.cloudflare.com/client/v4/accounts/${account}/`;
const workerPath = "workers/workers/shared-shopping-list";
const appsPath = "access/apps?page=1&per_page=50";
const login = `https://fixture.cloudflareaccess.com/cdn-cgi/access/login/${host}`;
const digest = (values) => hash(JSON.stringify(values));
function fixture() {
  const worker = {
    name: "shared-shopping-list",
    id: "b".repeat(32),
    subdomain: {
      enabled: true,
      previews_enabled: false,
      url: `https://${host}`,
    },
  };
  const app = {
    id: id(1),
    type: "self_hosted",
    name: "Synthetic shopping",
    destinations: [{ type: "worker", worker_id: worker.id }],
    allowed_idps: [id(4)],
    auto_redirect_to_identity: true,
    session_duration: "24h",
    policies: [{ id: id(3), precedence: 1 }],
  };
  const detail = { ...structuredClone(app), aud: "d".repeat(64) };
  const trust = {
    hostHash: hash(host),
    googleSelector: googleSelector(account, id(4)),
    precedence: 1,
    policyTag: digest(["access-policy-v1", account, id(3)]),
    appPin: digest([
      "shopping-app-v1",
      account,
      [host, app.name, app.id, worker.id, "24h"],
      detail.aud,
    ]),
  };
  const list = {
    result: [app],
    result_info: {
      page: 1,
      count: 1,
      per_page: 50,
      total_count: 1,
      total_pages: 1,
    },
  };
  const table = new Map([
    [root + workerPath, { result: worker }],
    [root + appsPath, list],
    [`${root}access/apps/${app.id}`, { result: detail }],
    [`https://${host}/`, () => Response.redirect(login)],
  ]);
  return { app, detail, worker, list, trust, table };
}
const policyURL = `${root}access/policies/${id(3)}`;
function initialFixture() {
  const f = fixture();
  f.trust.policyTag = null;
  f.trust.appPin = null;
  f.table.set(policyURL, {
    result: { id: id(3), name: "The Tokutakes", account_id: account },
  });
  return f;
}
async function exercise(f, overrides = {}, output = () => assert.fail()) {
  const logs = [],
    calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    const item = f.table.get(url);
    if (!item) throw Error(token);
    return typeof item === "function"
      ? item()
      : Response.json({ success: true, errors: [], messages: [], ...item });
  };
  const code = await run(
    { ...env, ...overrides },
    request,
    (s) => logs.push(s),
    f.trust,
    output,
  );
  const raw = logs.join("\n");
  assert.match(
    raw,
    /^Access bootstrap: [A-Z_]+(?:\nShopping audience readable|\nPolicy fingerprint: [a-f0-9]{64}\nApplication fingerprint: [a-f0-9]{64}\nApp session seconds: [0-9]+)?$/,
  );
  if (logs[0] === "Access bootstrap: REVIEW_REQUIRED") {
    const verified = fixture().trust;
    assert.equal(logs[1], `Policy fingerprint: ${verified.policyTag}`);
    assert.equal(logs[2], `Application fingerprint: ${verified.appPin}`);
  } else assert.ok(!raw.includes("fingerprint:"));
  for (const value of [
    token,
    account,
    host,
    id(1),
    id(3),
    id(4),
    "d".repeat(64),
    "Synthetic",
    "The Tokutakes",
    "example.invalid",
  ])
    assert.ok(!raw.includes(value));
  for (const { url, options } of calls) {
    assert.equal(options.method, "GET");
    assert.equal(options.body, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(f.table.has(url));
    if (url.includes("policies")) {
      assert.equal(url, policyURL);
      assert.equal(f.trust.policyTag, null);
      assert.equal(f.trust.appPin, null);
    }
    if (url.startsWith(root)) {
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
    } else {
      assert.equal(url, `https://${host}/`);
      assert.equal(options.headers, undefined);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "manual");
    }
  }
  return { code, stage: logs[0].split(": ")[1], n: calls.length };
}
test("one scoped app, list without AUD, three API reads and one anonymous login check", async () => {
  assert.deepEqual(await exercise(fixture()), {
    code: 0,
    stage: "OWN_BINDING_OK",
    n: 4,
  });
});
test("only unpinned discovery reads the exact policy, never grants approval or inspects rules", async () => {
  for (const extra of [
    {},
    {
      app_count: 9,
      require: [],
      include: [{ email: { email: "private@example.invalid" } }],
      decision: "deny",
    },
  ]) {
    const f = initialFixture();
    Object.assign(f.table.get(policyURL).result, extra);
    assert.deepEqual(await exercise(f), {
      code: 1,
      stage: "REVIEW_REQUIRED",
      n: 5,
    });
  }
  const pinned = fixture();
  pinned.table.set(policyURL, () => {
    throw Error(token);
  });
  assert.deepEqual(await exercise(pinned), {
    code: 0,
    stage: "OWN_BINDING_OK",
    n: 4,
  });
});
test("partial or malformed pins cannot re-enter discovery", async () => {
  for (const field of ["appPin", "policyTag"])
    for (const bad of [null, undefined, "", false, "not-hex"]) {
      const f = fixture();
      f.trust[field] = bad;
      assert.deepEqual(await exercise(f), {
        code: 1,
        stage: "PIN_STATE",
        n: 0,
      });
    }
});
test("wrong policy identity, denied scope or missing policy suppress the candidate", async () => {
  for (const change of [
    { id: id(7) },
    { uid: id(6) },
    { name: "Other" },
    { name: "The Tokutakes " },
    { account_id: "b".repeat(32) },
    { name: undefined },
    { id: undefined },
  ]) {
    const f = initialFixture();
    Object.assign(f.table.get(policyURL).result, change);
    assert.deepEqual(await exercise(f), {
      code: 1,
      stage: "INITIAL_POLICY_IDENTITY",
      n: 5,
    });
  }
  for (const status of [401, 403, 404]) {
    const f = initialFixture();
    f.table.set(policyURL, () => new Response(token, { status }));
    assert.equal(
      (await exercise(f)).stage,
      status === 404
        ? "INITIAL_POLICY_READ_NOT_FOUND"
        : "INITIAL_POLICY_READ_DENIED",
    );
  }
});
test("discovery never looks up a policy if detail or login does not confirm the app", async () => {
  const f = initialFixture();
  f.detail.policies[0].id = id(6);
  assert.equal((await exercise(f)).n, 3);
  const g = initialFixture();
  g.table.set(`https://${host}/`, () => new Response("public"));
  assert.deepEqual(await exercise(g), { code: 1, stage: "PUBLIC_LOGIN", n: 4 });
});
test("no cross-app or policy data required, projected rules and counts do not drive this check", async () => {
  const f = fixture();
  Object.assign(f.app.policies[0], {
    app_count: 2,
    include: [{ email: { email: "private@example.invalid" } }],
    require: [],
  });
  assert.equal((await exercise(f)).code, 0);
});
test("trusted owner, protected SHA256 main, no replays or debug", async () => {
  for (const change of [
    { GITHUB_REPOSITORY: "other" },
    { GITHUB_REF: "refs/heads/other" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_EVENT_NAME: "workflow_run" },
    { GITHUB_ACTOR: "other" },
    { GITHUB_TRIGGERING_ACTOR: "other" },
    { GITHUB_WORKFLOW_REF: "other" },
    { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { TRUSTED_MAIN: "a".repeat(64) },
    { GITHUB_WORKFLOW_SHA: "a".repeat(64) },
    { RUNNER_DEBUG: "1" },
    { NODE_DEBUG: "http" },
    { NODE_OPTIONS: "--inspect" },
    { CLOUDFLARE_READ_TOKEN: "" },
    { CLOUDFLARE_ACCOUNT_ID: "x" },
    {
      GITHUB_SHA: sha.slice(0, 40),
      TRUSTED_MAIN: sha.slice(0, 40),
      GITHUB_WORKFLOW_SHA: sha.slice(0, 40),
    },
  ]) {
    const result = await exercise(fixture(), change);
    assert.equal(result.code, 1);
    assert.equal(result.n, 0);
  }
});
test("pin catches substitution even when list and detail agree", async () => {
  for (const change of [
    (r) => (r.name = "Other"),
    (r) => (r.session_duration = "1h"),
    (r) => (r.policies[0].id = id(7)),
    (r) => (r.allowed_idps = [id(9)]),
    (r) => (r.aud = "e".repeat(64)),
    (r) => (r.auto_redirect_to_identity = false),
    (r) => (r.destinations[0].worker_id = "d".repeat(32)),
    (r) => (r.policies[0].precedence = 2),
    (r) => r.policies.push({ id: id(8) }),
    (r) => (r.policies = []),
    (r) => (r.policies[0].decision = "bypass"),
    (r) => (r.policies[0].reusable = false),
  ]) {
    const f = fixture();
    for (const a of [f.app, f.detail]) change(a);
    assert.equal((await exercise(f)).code, 1);
  }
});
test("list, detail, Worker, host, login scope and unknown settings stop independently", async () => {
  for (const change of [
    (f) => (f.worker.name = "other"),
    (f) => (f.worker.subdomain.enabled = false),
    (f) => (f.worker.subdomain.previews_enabled = true),
    (f) => (f.worker.subdomain.url += "/other"),
    (f) => (f.trust.hostHash = hash("other")),
    (f) => (f.list.result = []),
    (f) => f.list.result.push(f.app),
    (f) => (f.list.result_info.total_count = 2),
    (f) => (f.list.result_info.page = 2),
    (f) => (f.detail.id = id(2)),
    (f) => delete f.detail.aud,
    (f) => (f.detail.policies[0].id = id(2)),
    (f) => f.detail.allowed_idps.push(id(2)),
    (f) => (f.detail.options_preflight_bypass = true),
    (f) => (f.detail.allow_authenticate_via_warp = true),
    (f) => (f.detail.read_service_tokens_from_header = "token"),
    (f) => (f.detail.unknown = true),
    (f) => f.detail.destinations.push({ type: "worker" }),
    (f) => (f.detail.policies[0].account_id = "d".repeat(32)),
  ]) {
    const f = fixture();
    change(f);
    assert.equal((await exercise(f)).code, 1);
  }
});
test("missing total requires an empty next page", async () => {
  for (const rows of [[], [{}]]) {
    const f = fixture();
    delete f.list.result_info;
    f.table.set(root + appsPath.replace("page=1", "page=2"), { result: rows });
    assert.equal((await exercise(f)).code, rows.length);
  }
});
test("public response, arbitrary redirects and login lookalikes fail", async () => {
  for (const location of [
    null,
    "https://evil.invalid/",
    "https://fixture.cloudflareaccess.com.evil.invalid/cdn-cgi/access/login/",
    "https://fixture.cloudflareaccess.com/other",
    login.replace("https:", "http:"),
  ]) {
    const f = fixture();
    f.table.set(`https://${host}/`, () =>
      location ? Response.redirect(location) : new Response("public"),
    );
    assert.equal((await exercise(f)).stage, "PUBLIC_LOGIN");
  }
});
test("denied scope, redirection, bad response and exceptions never expose values", async () => {
  for (const url of fixture().table.keys()) {
    const f = fixture();
    f.table.set(url, () => new Response(token, { status: 403 }));
    assert.equal((await exercise(f)).code, 1);
  }
  for (const bad of [
    () => {
      throw Error(token);
    },
    () => Response.redirect(login),
    () => Response.json({ success: false, errors: [token] }),
    () =>
      Response.json({
        success: true,
        errors: [],
        result: token.repeat(100000),
      }),
  ]) {
    const f = fixture();
    f.table.set(root + workerPath, bad);
    assert.equal((await exercise(f)).code, 1);
  }
});
test("only a pinned push exports an AUD digest and a scope, never a credential", async () => {
  const ci = {
    GITHUB_WORKFLOW_REF:
      "ttokutake/shared-shopping-list/.github/workflows/ci.yml@refs/heads/main",
    GITHUB_EVENT_NAME: "push",
    GITHUB_RUN_ID: "12345",
    GITHUB_REPOSITORY_ID: "1515280454",
    MANIFEST: "7".repeat(64),
    GITHUB_OUTPUT: "isolated",
  };
  let writes = 0;
  const sink = (path, body) => {
    writes++;
    assert.equal(path, "isolated");
    assert.equal(
      body,
      `audience=${hash("d".repeat(64))}\nscope=${digest(["12345", sha, account, ci.MANIFEST, hash("d".repeat(64))])}\n`,
    );
  };
  assert.equal((await exercise(fixture(), ci, sink)).code, 0);
  for (const change of [
    { GITHUB_REPOSITORY_ID: "1" },
    { GITHUB_EVENT_NAME: "workflow_run" },
    { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { MANIFEST: "" },
  ])
    assert.equal(
      (await exercise(fixture(), { ...ci, ...change }, sink)).code,
      1,
    );
  assert.deepEqual(
    await exercise(fixture(), { GITHUB_EVENT_NAME: "schedule" }, sink),
    { code: 0, stage: "OWN_BINDING_OK", n: 4 },
  );
  assert.equal((await exercise(initialFixture(), ci, sink)).n, 0);
  for (const fail of [
    (f) => (f.detail.aud = "7".repeat(64)),
    (f) => (f.worker.subdomain.previews_enabled = true),
    (f) => (f.app.policies[0].id = id(9)),
    (f) => f.table.set(`https://${host}/`, () => new Response("public")),
  ]) {
    const f = fixture();
    fail(f);
    assert.equal((await exercise(f, ci, sink)).code, 1);
  }
  assert.equal(writes, 1);
});
