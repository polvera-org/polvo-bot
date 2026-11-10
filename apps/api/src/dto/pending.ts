// DTO gaps: what the API needs or sends that `packages/shared` does not have yet. Each is a zod
// schema with a one-line note. They move to shared at `contract-freeze`; until then the API
// validates with these, and every one is a strict superset of shared's shape, so the web app's
// existing calls keep working.
//
// Empty: every gap has moved into `packages/shared` or was settled at integration.
export {};
