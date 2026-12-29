import { inspect } from "./bootstrap.mjs";

export async function run(env, request, log, trust) {
  const result = await inspect(env, request, trust);
  log(`Access bootstrap: ${result.stage}`);
  if (result.audReadable) log("Shopping audience readable");
  if (result.stage === "REVIEW_REQUIRED") {
    log(`Policy fingerprint: ${result.policyTag}`);
    log(`Application fingerprint: ${result.appPin}`);
    log(`App session seconds: ${result.duration}`);
  }
  return result.ok ? 0 : 1;
}

if (import.meta.main)
  process.exitCode = await run(process.env, fetch, console.log);
