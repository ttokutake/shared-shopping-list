import { createECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";

export const members = [
  {
    user_uuid: "00000000-0000-4000-8000-000000000001",
    email: "a@example.invalid",
    name: "あおい",
  },
  {
    user_uuid: "00000000-0000-4000-8000-000000000002",
    email: "b@example.invalid",
    name: "はる",
  },
];
export function localRuntime({
  port = 0,
  entry,
  identity,
  persist,
  audience = "local",
  authenticatedAudience = "local",
  allowed = JSON.stringify(members.map((m) => m.email)),
  offline = false,
  mockPush = false,
  pushService,
  vapid = mockPush ? testVapid() : undefined,
} = {}) {
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
  const [{ name, class_name: className }] = config.durable_objects.bindings;
  const file = "worker.js";
  return new Miniflare({
    host: "127.0.0.1",
    cf: false,
    unsafeInspectDurableObjects: (!entry || mockPush || offline) && !persist,
    port,
    resourcePersistencePath: persist,
    telemetry: { enabled: false },
    workers: [
      {
        dev:
          offline || mockPush
            ? {
                outboundService: {
                  type: "fetcher",
                  handler:
                    !offline && pushService
                      ? pushService
                      : () => new Response(null, { status: 403 }),
                },
              }
            : undefined,
        config: {
          name: config.name,
          compatibilityDate: config.compatibility_date,
          access: identity
            ? { dev: { aud: authenticatedAudience, identity } }
            : undefined,
          manifest: {
            mainModule: entry ? "local.js" : mockPush ? "mock.js" : file,
            modulesRoot: process.cwd(),
            modules: {
              ...(entry
                ? { "local.js": { type: "esm", contents: entry } }
                : {}),
              ...(mockPush
                ? { "mock.js": { type: "esm", contents: mockTransport() } }
                : {}),
              [file]: {
                type: "esm",
                contents: readFileSync("bundle/worker.js", "utf8"),
              },
            },
          },
          env: {
            ...(mockPush
              ? Object.fromEntries(
                  Object.entries(vapid).map(([key, value]) => [
                    key,
                    { type: "text", value },
                  ]),
                )
              : {}),
            ...(allowed === null
              ? {}
              : {
                  ACCESS_ALLOWED_EMAILS_JSON: { type: "text", value: allowed },
                }),
            ACCESS_AUD: { type: "text", value: audience },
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

export function testVapid() {
  const pair = createECDH("prime256v1");
  const key = pair.generateKeys();
  const secret = pair.getPrivateKey();
  return {
    VAPID_PUBLIC_KEY: key.toString("base64url"),
    VAPID_PRIVATE_KEY: Buffer.concat([
      Buffer.alloc(32 - secret.length),
      secret,
    ]).toString("base64url"),
    VAPID_SUBJECT: "mailto:test@example.invalid",
  };
}

// This isolated test entry intercepts only the network boundary. Never bind
// these synthetic credentials to a worker that can use the live transport.
function mockTransport() {
  return `
 import {ShoppingList as List} from "./worker.js";
 export {default} from "./worker.js";
 export class ShoppingList extends List{
   get transport(){
     const sender=super.transport;
     if(!sender)return;
     return {
       ...sender,
       request:async(url,init)=>{
         const sql=this.ctx.storage.sql;
         if(init.redirect!=="manual"||init.method!=="POST"||!init.signal||Number(init.headers.TTL)>300) throw Error();
         sql.exec("CREATE TABLE IF NOT EXISTS sent(payload BLOB, status INTEGER, headers TEXT)");
         const status=url.includes("/gone-")?410:url.includes("/missing-")?404:url.includes("/retry-")&&!sql.exec("SELECT 1 FROM sent WHERE status=503").toArray().length?503:201;
         sql.exec("INSERT INTO sent VALUES(?,?,?)",new Uint8Array(init.body).buffer,status,JSON.stringify(init.headers));
         return new Response(null,{status});
       }
     }
   }
 }`;
}
