/**
 * `@polvo/db/github`: the GitHub plugin's tables (`gh_*`) and their base repositories, for
 * `packages/plugins/github`. The tables are migrated with every space's schema (tenant 0005).
 */
export * from "./schema/github.js";
export * from "./repos/github.js";
