import { inspect } from "./bootstrap.mjs";

export async function run(env, request, log, trust) {
  const result = await inspect(env, request, trust);
  log(`Access bootstrap: ${result.stage}`);
  if (result.audReadable) log("Shopping audience readable");
  if (result.candidate) log(`Review fingerprint: ${result.candidate}`);
  return result.ok ? 0 : 1;
}

if (import.meta.main)
  process.exitCode = await run(process.env, fetch, console.log);
