import { parseArgs } from "node:util";
import { localRuntime, members } from "./runtime.mjs";

// Only this local entry supplies an Access context. Never bundled by Wrangler.
export function localEntry(test = false) {
  return `
import worker from "./worker.js";
export { ShoppingList } from "${test ? "./mock.js" : "./worker.js"}";
export default {
 async fetch(req,env){
 const url=new URL(req.url)
 if(!["localhost","127.0.0.1"].includes(url.hostname))return new Response(null,{status:403})
 const origin=url.origin
 url.protocol="https:"
 const request=new Request(url,req)
 if(req.headers.get("origin")===origin) request.headers.set("origin",url.origin)
 const user=${test ? 'req.headers.get("x-test-user") || (url.pathname==="/sw.js" ? /^test-sw=([ab])$/.exec(req.headers.get("cookie"))?.[1] : null)' : '"a"'}
 const access=user?{aud:user==="expired"?"old":"local",async getIdentity(){return ${JSON.stringify(members)}[user==="a"?0:user==="b"?1:-1]}}:undefined
 const response=await worker.fetch(request,env,{access})
 // Playwright page headers do not propagate to service worker updates.
 if(${test} && response.ok && url.pathname==="/" && ["a","b"].includes(user))
   response.headers.set("Set-Cookie","test-sw="+user+"; Path=/sw.js; HttpOnly; SameSite=Strict")
 return response
 }
}`;
}

if (import.meta.main) {
  const {
    values: { port, host },
  } = parseArgs({
    options: {
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "3000" },
      strictPort: { type: "boolean" },
    },
  });
  if (host !== "127.0.0.1") throw Error("Local only");
  const test = process.env.LIST_E2E === "1";
  const runtime = localRuntime({
    port: Number(port),
    entry: localEntry(test),
    mockPush: test,
    persist: test ? undefined : ".wrangler/local",
  });
  console.log((await runtime.ready).href);
}
