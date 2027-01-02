import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

// 対象は Vite が生成した2つの画面のバンドルだけ。public/ からのコピーは除く。
const manifestPath = "dist/.vite/manifest.json";
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const hashed = new Set();
for (const key of ["index.html", "src/flyers/today.tsx"]) {
  const { file, css } = manifest[key];
  if (
    !/^assets\/(index|today)-[\w-]{8}\.js$/.test(file) ||
    css?.length !== 1 ||
    !/^assets\/(index|today)-[\w-]{8}\.css$/.test(css[0])
  )
    throw Error("Expected hashed bundles");
  hashed.add(`dist/${file}`);
  hashed.add(`dist/${css[0]}`);
}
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
  const immutable = hashed.has(path);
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
// バージョンを固定した pdfjs-dist からコピーしたレンダラーを検証する。
const renderer = {
  "pdf.min.mjs":
    "e0be3863c23c8af2305b16548febd58e7f8874a460253317d7771cddbc1c0f6d",
  "pdf.worker.min.mjs":
    "0613f41490dd6aaceed7a93fbbd38c85e6d6aa60474b6588c6e7709cfbe18cb3",
  LICENSE: "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594",
};
for (const [name, digest] of Object.entries(renderer)) {
  const license = name === "LICENSE";
  const bytes = readFileSync(
    `node_modules/pdfjs-dist/${license ? "" : "build/"}${name}`,
  );
  if (createHash("sha256").update(bytes).digest("hex") !== digest)
    throw Error("Unexpected PDF.js asset");
  assets.push([
    `/fuji-reader/${name}`,
    {
      type: license ? "text/plain" : "text/javascript",
      body: bytes.toString("utf8"),
      etag: license ? undefined : `"${digest}"`,
    },
  ]);
}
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
