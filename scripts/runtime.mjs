import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";

export const members = [
  { email: "a@example.invalid", name: "あおい" },
  { email: "b@example.invalid", name: "はる" },
];
export function localRuntime({
  port = 0,
  entry,
  identity,
  persist,
  household = members,
} = {}) {
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
  const [{ name, class_name: className }] = config.durable_objects.bindings;
  const file = "worker.js";
  return new Miniflare({
    host: "127.0.0.1",
    cf: false,
    unsafeInspectDurableObjects: !entry && !persist,
    port,
    resourcePersistencePath: persist,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: config.name,
          compatibilityDate: config.compatibility_date,
          access: identity ? { dev: { aud: "local", identity } } : undefined,
          manifest: {
            mainModule: entry ? "local.js" : file,
            modulesRoot: process.cwd(),
            modules: {
              ...(entry
                ? { "local.js": { type: "esm", contents: entry } }
                : {}),
              [file]: {
                type: "esm",
                contents: readFileSync("bundle/worker.js", "utf8"),
              },
            },
          },
          env: {
            HOUSEHOLD: { type: "text", value: JSON.stringify(household) },
            ACCESS_AUD: { type: "text", value: "local" },
            [name]: {
              type: "durable-object",
              worker: config.name,
              exportName: className,
            },
          },
          exports: {
            [className]: { type: "durable-object", storage: "sqlite" },
          },
        },
      },
    ],
  });
}
