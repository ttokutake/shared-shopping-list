import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const files = readdirSync("dist", {
  recursive: true,
  withFileTypes: true,
}).filter((f) => f.isFile());
const assets = files.map((f) => {
  const path = `${f.parentPath}/${f.name}`.replaceAll("\\", "/");
  const type = f.name.endsWith(".js")
    ? "text/javascript"
    : f.name.endsWith(".css")
      ? "text/css"
      : "text/html";
  return [
    path === "dist/index.html" ? "/" : path.slice(4),
    { type: `${type}; charset=utf-8`, body: readFileSync(path, "utf8") },
  ];
});
mkdirSync(".worker", { recursive: true });
writeFileSync(
  ".worker/assets.js",
  `export const assets=new Map(${JSON.stringify(assets)});`,
);
execFileSync("wrangler", ["deploy", "--dry-run", "--outdir", "bundle"], {
  stdio: "inherit",
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
});
writeFileSync(
  "bundle.sha256",
  execFileSync("sha256sum", ["bundle/worker.js", "wrangler.jsonc"]),
);
