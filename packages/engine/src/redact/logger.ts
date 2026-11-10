// Redaction at the log sink (architecture 7.5, "Logs"). Two shapes: a wrapper around the kernel's
// `Logger`, and pino `hooks.logMethod` for the composition root, which owns the pino instance.
import type { Logger, Redactor } from "@polvo/kernel";

/** A `Logger` whose every message, bound field and child binding passes the redactor. */
export function redactingLogger(log: Logger, r: Redactor): Logger {
  const wrap =
    (fn: Logger["debug"]): Logger["debug"] =>
    (o, msg) => {
      const obj = typeof o === "string" ? r.redact(o) : r.redactJson(o);
      if (msg === undefined) fn(obj);
      else fn(obj, r.redact(msg));
    };
  return {
    debug: wrap(log.debug.bind(log)),
    info: wrap(log.info.bind(log)),
    warn: wrap(log.warn.bind(log)),
    error: wrap(log.error.bind(log)),
    child: (bindings) => redactingLogger(log.child(r.redactJson(bindings)), r),
  };
}

/**
 * For `pino({ hooks: pinoRedactHooks(redactor) })`: every argument of every log call is redacted
 * before pino serializes it. Typed structurally so this package does not depend on pino.
 */
export function pinoRedactHooks(r: Redactor): {
  logMethod(this: unknown, args: unknown[], method: (...a: unknown[]) => void): void;
} {
  return {
    logMethod(args, method) {
      method.apply(
        this,
        args.map((a) => (typeof a === "string" ? r.redact(a) : r.redactJson(a))),
      );
    },
  };
}
