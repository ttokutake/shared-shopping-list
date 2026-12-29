// Adapted from ttokutake/supermarket-flyers 15f5617395b35f017621e24f0a9398b827156e0e infra/access/audit.mjs
import { isDeepStrictEqual as equal } from "node:util";
import { checkAppShape, checked, knownWorkerShape } from "./validation.mjs";

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hostname =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const one = (values) =>
  Array.isArray(values) && values.length === 1 ? values[0] : undefined;
export const text = (value, re) => typeof value === "string" && re.test(value);

export function unrelated(app, e, account, workerIds) {
  if (
    app.type !== "self_hosted" ||
    !Array.isArray(app.destinations) ||
    !app.destinations.length ||
    !Array.isArray(app.policies) ||
    !app.policies.every(
      (p) =>
        text(p?.id, uuid) && p.id.toLowerCase() !== e.policy_id.toLowerCase(),
    )
  )
    return false;
  // Only an exact single-Worker binding is disjoint by ID alone.
  const dest = one(app.destinations);
  if (dest?.type === "worker") {
    const id = dest.worker_id;
    const link = one(app.policies);
    if (
      !text(id, /^[a-f0-9]{32}$/) ||
      workerIds.has(id) ||
      !equal(dest, { type: "worker", worker_id: id }) ||
      Object.hasOwn(app, "domain") ||
      Object.hasOwn(app, "self_hosted_domains") ||
      (app.uid !== undefined && app.uid !== app.id) ||
      !link ||
      (link.uid !== undefined && link.uid !== link.id) ||
      (link.account_id !== undefined && link.account_id !== account) ||
      (link.app_count !== undefined && link.app_count !== 1) ||
      !knownWorkerShape(app, link)
    )
      return false;
    workerIds.add(id);
    return true;
  }
  const separate = (uri) =>
    typeof uri === "string" &&
    hostname.test(uri.split("/")[0]) &&
    uri.split("/")[0] !== e.hostname;
  return (
    app.destinations.every((d) => d?.type === "public" && separate(d.uri)) &&
    (app.domain === undefined || separate(app.domain)) &&
    (app.self_hosted_domains === undefined ||
      app.self_hosted_domains.every(separate))
  );
}

export function checkBinding(app, policy, e, account) {
  const binding = one(app.policies);
  checked(binding);
  checkAppShape(app, binding, policy, account);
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
      [binding, policy].every((p) =>
        [
          "approval_required",
          "isolation_required",
          "purpose_justification_required",
        ].every((key) => p[key] === undefined || p[key] === false),
      ) &&
      [
        "decision",
        "name",
        "include",
        "require",
        "exclude",
        "reusable",
        "app_count",
      ].every((k) => !(k in binding) || equal(binding[k], policy[k])),
  );
}
