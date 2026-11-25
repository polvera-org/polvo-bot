// Deadlines for calls into plugin code, and the sink that records plugin failures (design §5.1).
// `guard` is pure: it never touches the kernel's state. The runtime, the tool pipeline, the
// trigger manager and the intake each wrap their own plugin calls with it.
import { KernelError } from "./errors.js";
import { serviceKey } from "./kernel.js";

export const PLUGIN_OPS = [
  "load",
  "enable",
  "dispose",
  "health",
  "action",
  "settings.locks",
  "tool.confirm",
  "tool.estimate",
  "tool.execute",
  "node.run",
  "node.resume",
  "trigger.arm",
  "channel.send",
  "channel.update",
  "harness.models",
  "event",
  "job",
] as const;
export type PluginOp = (typeof PLUGIN_OPS)[number];

/** Null: the call has its own timeout (tool execute, node policy, poller timeoutMs). */
export const PLUGIN_DEADLINE_MS: Record<PluginOp, number | null> = {
  load: 10_000,
  enable: 15_000,
  dispose: 5_000,
  health: 5_000,
  action: 30_000,
  "settings.locks": 5_000,
  "tool.confirm": 5_000,
  "tool.estimate": 5_000,
  "tool.execute": null,
  "node.run": null,
  "node.resume": null,
  "trigger.arm": 10_000,
  "channel.send": 15_000,
  "channel.update": 15_000,
  "harness.models": 10_000,
  event: 10_000,
  job: null,
};

/** A plugin call passed its deadline. The call itself may still be running. */
export class PluginTimeout extends KernelError {
  constructor(
    readonly pluginId: string,
    readonly op: PluginOp,
    readonly ms: number,
  ) {
    super("plugin_timeout", `plugin "${pluginId}" ${op} timed out after ${ms} ms`);
    this.name = "PluginTimeout";
  }
}

export interface GuardOptions<T> {
  /** Overrides `PLUGIN_DEADLINE_MS[op]`. Absent and null there: no deadline. */
  ms?: number;
  /** Aborts `fn`'s signal too. The guard then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Receives a value that resolved after the deadline (e.g. to dispose what it built). */
  onLate?: (value: T) => void;
}

/**
 * Runs fn with an AbortSignal that fires at the deadline (opts.ms ?? PLUGIN_DEADLINE_MS[op]) or
 * when opts.signal aborts. Rejects PluginTimeout at the deadline; a later resolution is passed to
 * onLate (e.g. to dispose what it built) and otherwise dropped. Errors pass through unchanged.
 */
export function guard<T>(
  pluginId: string,
  op: PluginOp,
  fn: (signal: AbortSignal) => T | Promise<T>,
  opts: GuardOptions<T> = {},
): Promise<T> {
  const ms = opts.ms ?? PLUGIN_DEADLINE_MS[op];
  const ctl = new AbortController();
  const outer = opts.signal;
  if (outer?.aborted) {
    ctl.abort(outer.reason);
    return Promise.reject(abortReason(outer));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      settled = true;
      if (timer) clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      finish();
      ctl.abort(outer!.reason);
      reject(abortReason(outer!));
    };
    outer?.addEventListener("abort", onAbort);
    if (ms !== null) {
      timer = setTimeout(() => {
        if (settled) return;
        finish();
        const err = new PluginTimeout(pluginId, op, ms);
        ctl.abort(err);
        reject(err);
      }, ms);
    }

    let result: Promise<T>;
    try {
      result = Promise.resolve(fn(ctl.signal));
    } catch (err) {
      finish();
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the plugin's error passes through unchanged
      reject(err);
      return;
    }
    result.then(
      (value) => {
        if (!settled) {
          finish();
          resolve(value);
          return;
        }
        if (opts.onLate) {
          try {
            opts.onLate(value);
          } catch {
            // ignore: onLate is cleanup after the caller has moved on; its failure has nowhere to go
          }
        }
      },
      (err: unknown) => {
        if (settled) return;
        finish();
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the plugin's error passes through unchanged
        reject(err);
      },
    );
  });
}

/** The signal's reason when it is an Error (the usual case), else a plain abort error. */
const abortReason = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error("The operation was aborted.");

/** Where plugin failures go. The kernel step computes `degraded` from them (design §5.1, H-04). */
export interface PluginFailureSink {
  /** Never throws. `core` is ignored. */
  report(spaceId: string, pluginId: string, op: PluginOp, error: unknown): void;
  ok(spaceId: string, pluginId: string, op: PluginOp): void;
}

export const PluginFailures = serviceKey<PluginFailureSink>("plugin-failures");

/** The default sink until the failure ledger lands: drops everything. */
export const noopPluginFailures = (): PluginFailureSink => ({
  report() {},
  ok() {},
});
