import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { allowedEmails } from "../server/allowlist.ts";
import { releaseScope } from "./access/bootstrap.mjs";
import { checked } from "./access/validation.mjs";

const files = ["worker.js", "wrangler.jsonc"];
const hash = (data) => createHash("sha256").update(data).digest("hex");
export function manifest(dir) {
  checked(equal(readdirSync(dir).sort(), files));
  return hash(
    files
      .map((name) => {
        const path = join(dir, name);
        checked(lstatSync(path).isFile());
        return `${hash(readFileSync(path))}  ${name}\n`;
      })
      .join(""),
  );
}

export function target(dir) {
  const config = JSON.parse(readFileSync(join(dir, "wrangler.jsonc"), "utf8"));
  checked(
    /^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date) &&
      equal(config, {
        name: "shared-shopping-list",
        main: "server/worker.ts",
        compatibility_date: config.compatibility_date,
        workers_dev: true,
        preview_urls: false,
        observability: { enabled: false },
        durable_objects: {
          bindings: [{ name: "LIST", class_name: "ShoppingList" }],
        },
        migrations: [{ tag: "v1", new_sqlite_classes: ["ShoppingList"] }],
      }),
  );
}

export function publish(env, execute = spawnSync) {
  const {
    RUNNER_TEMP: temp,
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: token,
    AUDIENCE: aud,
  } = env;
  checked(releaseScope(env, aud) === env.SCOPE);
  const dir = join(temp, "release");
  checked(manifest(dir) === env.MANIFEST);
  target(dir);
  const emails = allowedEmails(env.ACCESS_ALLOWED_EMAILS_JSON);
  checked(
    emails && typeof token === "string" && /^[!-~]{20,1024}$/.test(token),
  );
  const home = mkdtempSync(join(temp, "private-"));
  try {
    const path = join(home, "bindings.json");
    writeFileSync(
      path,
      JSON.stringify({
        ACCESS_AUD: `sha256:${aud}`,
        ACCESS_ALLOWED_EMAILS_JSON: JSON.stringify(emails),
      }),
      { flag: "wx", mode: 0o600 },
    );
    const result = execute(
      join(temp, "cli/node_modules/.bin/wrangler"),
      [
        "deploy",
        "worker.js",
        "--no-bundle",
        "--config",
        "wrangler.jsonc",
        "--secrets-file",
        path,
        "--message",
        `main ${env.GITHUB_SHA}`,
      ],
      {
        cwd: dir,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
        timeout: 180000,
        env: {
          PATH: env.PATH,
          HOME: home,
          TMPDIR: home,
          CI: "true",
          WRANGLER_WRITE_LOGS: "false",
          WRANGLER_SEND_METRICS: "false",
          CLOUDFLARE_ACCOUNT_ID: account,
          CLOUDFLARE_API_TOKEN: token,
        },
      },
    );
    checked(!result.error && result.status === 0);
    // Never forward raw CLI output. Only accept the fixed successful receipt.
    const version = result.stdout.match(
      /^Current Version ID: ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})[ \t]*$/m,
    )?.[1];
    return {
      version: version && !token.includes(version) ? version : "unconfirmed",
      list: /^env\.LIST \(ShoppingList\)[ \t]+Durable Object[ \t]*$/m.test(
        result.stdout,
      ),
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const receipt = publish(process.env);
    console.log(`Current Version ID: ${receipt.version}`);
    console.log(
      receipt.list
        ? "LIST (ShoppingList) binding confirmed"
        : "LIST binding unconfirmed",
    );
  } catch {
    console.error(
      "PUBLISH_STOPPED: check the target and current deployment before taking further action",
    );
    process.exitCode = 1;
  }
}
