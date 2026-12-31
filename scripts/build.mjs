import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

// Only the entry bundles produced by Vite qualify, never files copied from public/.
const manifestPath = "dist/.vite/manifest.json";
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const script = manifest["index.html"].file;
const style = manifest["style.css"].file;
if (
  !/^assets\/index-[\w-]{8}\.js$/.test(script) ||
  !/^assets\/style-[\w-]{8}\.css$/.test(style)
)
  throw Error("Expected content-hashed entry script and stylesheet");
const files = readdirSync("dist", {
  recursive: true,
  withFileTypes: true,
})
  .filter((f) => f.isFile())
  .map((f) => `${f.parentPath}/${f.name}`.replaceAll("\\", "/"))
  .filter((path) => path !== manifestPath);
const assets = files.map((path) => {
  const type = {
    js: "text/javascript",
    css: "text/css",
    html: "text/html",
    webmanifest: "application/manifest+json",
    png: "image/png",
  }[path.split(".").pop()];
  if (!type) throw Error("Unknown asset type");
  const immutable = path === `dist/${script}` || path === `dist/${style}`;
  return [
    path === "dist/index.html" ? "/" : path.slice(4),
    type === "image/png"
      ? { type, body: readFileSync(path, "base64") }
      : {
          type: `${type}; charset=utf-8`,
          body: readFileSync(path, "utf8"),
          immutable,
        },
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
