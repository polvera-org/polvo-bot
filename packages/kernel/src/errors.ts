// Errors the kernel throws. Each has a stable `code` so callers branch without string matching.
import { CodedError } from "@polvo/base";
import type { CodedErrorOptions } from "@polvo/base";

export type KernelErrorCode =
  | "service_taken"
  | "service_missing"
  | "invalid_manifest"
  | "duplicate_plugin"
  | "unknown_plugin"
  | "unknown_requirement"
  | "requirement_cycle"
  | "requirement_disabled"
  | "unknown_space"
  | "space_already_open"
  | "already_loaded"
  | "not_loaded"
  | "duplicate_registration"
  | "invalid_registration"
  | "scope_disposed"
  | "invalid_config"
  /** `PluginData.set` with a bad key, a value that is not JSON, or more than the size limit. */
  | "invalid_data"
  | "unknown_action"
  | "disposed"
  /** A plugin call ran past its deadline (`guard`, see `PluginTimeout`). */
  | "plugin_timeout"
  /** A plugin passed another space's `SpaceRef` to a space-bound service. */
  | "foreign_space"
  /** A plugin used a service it did not declare in `manifest.uses.services`, in strict mode. */
  | "undeclared_service"
  /** A plugin asked a voice call to run a tool whose effect a call may not use (`details.effect`). */
  | "effect_refused"
  /** The contract exists but this build does not implement it yet. */
  | "not_implemented";

export class KernelError extends CodedError<KernelErrorCode> {
  constructor(code: KernelErrorCode, message: string, options?: CodedErrorOptions<Record<string, unknown>>) {
    super(code, message, options);
    this.name = "KernelError";
  }
}

/** `Services.provide` on a key that already has an implementation. */
export class ServiceTaken extends KernelError {
  constructor(id: string) {
    super("service_taken", `service "${id}" is already provided`);
    this.name = "ServiceTaken";
  }
}

/** `Services.get` on a key nobody provided. */
export class ServiceMissing extends KernelError {
  constructor(id: string) {
    super("service_missing", `service "${id}" is not provided`);
    this.name = "ServiceMissing";
  }
}

/** `Kernel.reconfigure` with settings that do not match the manifest's schema. */
export class PluginConfigError extends KernelError {
  readonly issues: { key: string; message: string }[];
  constructor(pluginId: string, issues: { key: string; message: string }[]) {
    super(
      "invalid_config",
      `invalid settings for plugin "${pluginId}": ${issues.map((i) => `${i.key}: ${i.message}`).join("; ")}`,
    );
    this.name = "PluginConfigError";
    this.issues = issues;
  }
}

export { errorMessage } from "@polvo/base";
