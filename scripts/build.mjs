import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const files = readdirSync("dist", {
  recursive: true,
  withFileTypes: true,
}).filter((f) => f.isFile());
const assets = files.map((f) => {
  const path = `${f.parentPath}/${f.name}`.replaceAll("\\", "/");
  const type = {
    js: "text/javascript",
    css: "text/css",
    html: "text/html",
    webmanifest: "application/manifest+json",
    png: "image/png",
  }[f.name.split(".").pop()];
  if (!type) throw Error("Unknown asset type");
  return [
    path === "dist/index.html" ? "/" : path.slice(4),
    type === "image/png"
      ? { type, body: readFileSync(path, "base64") }
      : { type: `${type}; charset=utf-8`, body: readFileSync(path, "utf8") },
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
