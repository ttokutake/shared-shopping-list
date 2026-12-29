import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { releaseScope } from "./access/bootstrap.mjs";
import { manifest, publish, target } from "./publish.mjs";

const sha = "a".repeat(64);
const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
test("check the actual config and refuse any other target, routes, previews or migrations", (t) => {
  target(".");
  const temp = mkdtempSync(
    join(process.env.RUNNER_TEMP || tmpdir(), "config-"),
  );
  t.after(() => rmSync(temp, { recursive: true }));
  for (const extra of [
    { name: "other" },
    { account_id: "a".repeat(32) },
    { preview_urls: true },
    { routes: ["*"] },
    { assets: {} },
    { durable_objects: {} },
    { migrations: [] },
    { observability: { enabled: true } },
    { vars: {} },
  ]) {
    writeFileSync(
      join(temp, "wrangler.jsonc"),
      JSON.stringify({ ...config, ...extra }),
    );
    assert.throws(() => target(temp));
  }
});
test("publish only the tested pair once per protected push, isolate and clean both secrets", (t) => {
  const temp = mkdtempSync(
    join(process.env.RUNNER_TEMP || tmpdir(), "publish-"),
  );
  t.after(() => rmSync(temp, { recursive: true }));
  const dir = join(temp, "release");
  mkdirSync(dir);
  copyFileSync("wrangler.jsonc", join(dir, "wrangler.jsonc"));
  const file = join(dir, "worker.js");
  writeFileSync(file, "tested");
  const env = {
    RUNNER_TEMP: temp,
    GITHUB_SHA: sha,
    GITHUB_WORKFLOW_SHA: sha,
    TRUSTED_MAIN: sha,
    GITHUB_REPOSITORY: "ttokutake/shared-shopping-list",
    GITHUB_REPOSITORY_ID: "1515280454",
    GITHUB_WORKFLOW_REF:
      "ttokutake/shared-shopping-list/.github/workflows/ci.yml@refs/heads/main",
    GITHUB_EVENT_NAME: "push",
    GITHUB_RUN_ID: "12345",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REF: "refs/heads/main",
    GITHUB_REF_PROTECTED: "true",
    CLOUDFLARE_ACCOUNT_ID: "b".repeat(32),
    CLOUDFLARE_API_TOKEN: "deploy-test-token-only",
    ACCESS_ALLOWED_EMAILS_JSON: '["b@example.invalid","A@example.invalid"]',
    AUDIENCE: "e".repeat(64),
    MANIFEST: manifest(dir),
  };
  env.SCOPE = releaseScope(env, env.AUDIENCE);
  let calls = 0;
  for (const change of [
    { GITHUB_RUN_ID: "2222" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REF: "refs/heads/feature" },
    { TRUSTED_MAIN: "b".repeat(64) },
    { CLOUDFLARE_ACCOUNT_ID: "c".repeat(32) },
    { CLOUDFLARE_API_TOKEN: "" },
    { AUDIENCE: "" },
    { AUDIENCE: "a".repeat(64) },
    { SCOPE: "" },
    { MANIFEST: "a".repeat(64) },
    { RUNNER_DEBUG: "1" },
    ...["", "[]", '["a@example.invalid","A@example.invalid"]', "bad"].map(
      (ACCESS_ALLOWED_EMAILS_JSON) => ({ ACCESS_ALLOWED_EMAILS_JSON }),
    ),
  ]) {
    assert.throws(() => publish({ ...env, ...change }, () => calls++));
  }
  assert.equal(calls, 0);
  for (const outcome of ["success", "unexpected", "nonzero", "exception"]) {
    let secret;
    const invoke = () =>
      publish(env, (cmd, args, opts) => {
        calls++;
        assert.equal(cmd, join(temp, "cli/node_modules/.bin/wrangler"));
        assert.equal(opts.cwd, dir);
        assert.deepEqual(opts.stdio, ["ignore", "pipe", "ignore"]);
        assert.equal(opts.env.WRANGLER_WRITE_LOGS, "false");
        assert.equal(opts.env.ACCESS_ALLOWED_EMAILS_JSON, undefined);
        assert.equal(opts.env.CLOUDFLARE_API_TOKEN, env.CLOUDFLARE_API_TOKEN);
        secret = args[6];
        assert.deepEqual(args, [
          "deploy",
          "worker.js",
          "--no-bundle",
          "--config",
          "wrangler.jsonc",
          "--secrets-file",
          secret,
          "--message",
          `main ${sha}`,
        ]);
        assert.equal(statSync(secret).mode & 0o777, 0o600);
        assert.equal(statSync(opts.env.HOME).mode & 0o777, 0o700);
        assert.deepEqual(JSON.parse(readFileSync(secret, "utf8")), {
          ACCESS_AUD: `sha256:${env.AUDIENCE}`,
          ACCESS_ALLOWED_EMAILS_JSON:
            '["a@example.invalid","b@example.invalid"]',
        });
        if (outcome === "exception") throw Error("mock");
        return {
          status: outcome === "nonzero" ? 1 : 0,
          stdout:
            outcome === "unexpected"
              ? `Current Version ID: ${env.CLOUDFLARE_API_TOKEN}\nenv.LIST (Other)    Durable Object`
              : `${env.ACCESS_ALLOWED_EMAILS_JSON}\n${env.CLOUDFLARE_API_TOKEN}\nenv.LIST (ShoppingList)      Durable Object      \nCurrent Version ID: 12345678-1234-1234-1234-123456789abc\n`,
        };
      });
    if (outcome === "success")
      assert.deepEqual(invoke(), {
        version: "12345678-1234-1234-1234-123456789abc",
        list: true,
      });
    else if (outcome === "unexpected")
      assert.deepEqual(invoke(), { version: "unconfirmed", list: false });
    else assert.throws(invoke);
    assert.ok(secret && !existsSync(secret));
    assert.deepEqual(readdirSync(temp), ["release"]);
  }
  assert.equal(calls, 4);
  writeFileSync(file, "tampered");
  assert.throws(() => publish(env, () => calls++));
  writeFileSync(join(dir, ".env"), "");
  assert.throws(() => manifest(dir));
  assert.equal(calls, 4);
});
