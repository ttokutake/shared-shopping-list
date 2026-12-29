// Adapted from ttokutake/supermarket-flyers 15f5617395b35f017621e24f0a9398b827156e0e infra/access/audit.mjs
import { isDeepStrictEqual as equal } from "node:util";
import { checkAppShape, checked } from "./validation.mjs";

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const one = (values) =>
  Array.isArray(values) && values.length === 1 ? values[0] : undefined;
export const text = (value, re) => typeof value === "string" && re.test(value);

export function checkBinding(app, e, account) {
  const binding = one(app.policies);
  checked(binding);
  checkAppShape(app, binding, account);
  checked(
    app.id === e.application_id &&
      app.name === e.app_name &&
      app.type === "self_hosted" &&
      app.allow_authenticate_via_warp !== true &&
      app.read_service_tokens_from_header === undefined &&
      (app.self_hosted_domains === undefined ||
        equal(app.self_hosted_domains, [e.hostname])) &&
      (equal(app.destinations, [{ type: "worker", worker_id: e.worker_id }]) ||
        equal(app.destinations, [
          { type: "worker", worker_id: e.worker_id, uri: e.hostname },
        ])) &&
      equal(app.allowed_idps, [e.google_idp_id]) &&
      app.auto_redirect_to_identity === e.auto_redirect &&
      app.session_duration === e.session_duration &&
      (app.options_preflight_bypass === undefined ||
        app.options_preflight_bypass === false) &&
      binding.id === e.policy_id &&
      binding.precedence === e.precedence &&
      (binding.reusable === undefined || binding.reusable === true) &&
      (binding.decision === undefined || binding.decision === "allow"),
  );
}
