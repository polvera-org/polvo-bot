import type { Logger } from "../types.js";

export interface LogEntry {
  level: "debug" | "info" | "warn" | "error";
  bindings: Record<string, unknown>;
  data: Record<string, unknown>;
  msg: string;
}

export interface MemoryLogger extends Logger {
  /** Every line logged through this logger and its children, oldest first. */
  entries: LogEntry[];
  /** Everything logged, as one string. For "this secret appears in no log line" assertions. */
  text(): string;
}

/** A Logger that records instead of printing. Children share the parent's entries. */
export function createMemoryLogger(): MemoryLogger {
  const entries: LogEntry[] = [];
  const make = (bindings: Record<string, unknown>): Logger => {
    const at =
      (level: LogEntry["level"]) =>
      (o: object | string, msg?: string): void => {
        if (typeof o === "string") entries.push({ level, bindings, data: {}, msg: o });
        else entries.push({ level, bindings, data: { ...o }, msg: msg ?? "" });
      };
    return {
      debug: at("debug"),
      info: at("info"),
      warn: at("warn"),
      error: at("error"),
      child: (b) => make({ ...bindings, ...b }),
    };
  };
  return Object.assign(make({}), { entries, text: () => JSON.stringify(entries) });
}
