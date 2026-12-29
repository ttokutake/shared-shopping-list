// Match the account-specific selector already reviewed in Flyers.
import { createHash } from "node:crypto";
export function googleSelector(account, googleIdp) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "basketball-news/access/google-selector/v1",
        account,
        googleIdp,
      ]),
    )
    .digest("hex");
}
