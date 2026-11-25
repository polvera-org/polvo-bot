/**
 * PROVISIONAL (step `contract` of `docs/plans/health-github.flow.yaml`; the full contract, with
 * routes, rules, graphs and kernel gaps, is `docs/plans/health-github.contract.md`).
 *
 * The GitHub plugin (`packages/plugins/github`, id `github`) provides building blocks, not
 * behaviour: the connection (a bot machine-user's token), automation nodes, tools, and a bundle
 * with the Reviewer agent and two ready-made automations. Reviewing and fixing PRs are
 * automations. The per-repo switches on the GitHub screen are a friendly view onto those
 * automations, installed once per repo. Every safety rule is enforced inside the nodes, so a
 * custom automation built from them is just as safe.
 *
 * The files of `./github/` hold the wire DTOs (`/api/plugins/github/…`) and the node schemas, one
 * file per section; this barrel re-exports them all. They depend on zod only, so the plugin imports
 * the node schemas from here and the web and the API share them.
 */
export * from "./github/names.js";
export * from "./github/connection.js";
export * from "./github/params.js";
export * from "./github/answerers.js";
export * from "./github/nodes.js";
export * from "./github/bundled.js";
export * from "./github/repos.js";
export * from "./github/findings.js";
export * from "./github/runs.js";
export * from "./github/limits.js";
