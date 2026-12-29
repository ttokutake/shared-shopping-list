import { appendFileSync } from "node:fs";
import { inspect, releaseScope } from "./bootstrap.mjs";

export async function run(env, request, log, trust, output = appendFileSync) {
  const result = await inspect(env, request, trust);
  if (result.ok && env.GITHUB_EVENT_NAME === "push") {
    try {
      const scope = releaseScope(env, result.audience);
      output(
        env.GITHUB_OUTPUT,
        `audience=${result.audience}\nscope=${scope}\n`,
      );
    } catch {
      log("Access bootstrap: OUTPUT_FAILED");
      return 1;
    }
  }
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
