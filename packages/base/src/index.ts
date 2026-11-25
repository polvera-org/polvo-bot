// @polvo/base: the error base and the small helpers every package shares. Isomorphic (no node
// builtins); the node-only helpers are in `@polvo/base/node`.
export { CodedError, isCodedError } from "./errors.js";
export type { CodedErrorOptions } from "./errors.js";
export { clip, errorMessage, isRecord, slugify } from "./text.js";
export { sleep } from "./time.js";
