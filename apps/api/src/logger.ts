// The API's pino logger: every argument passes through the secret redactor before it is written
// (architecture 7.5), and request headers that carry a session never reach a log line.
import { pinoRedactHooks } from "@polvo/engine";
import type { Redactor } from "@polvo/kernel";
import pino from "pino";
import type { DestinationStream, Logger } from "pino";

import type { LogStore } from "./diagnostics/log-store.js";

export function createApiLogger(
  o: { level: string; redactor: Redactor; logStore?: LogStore },
  destination?: DestinationStream,
): Logger {
  const options = {
    level: o.level,
    hooks: pinoRedactHooks(o.redactor),
    redact: {
      paths: ["req.headers.cookie", "req.headers.authorization", 'res.headers["set-cookie"]'],
      censor: "[redacted]",
    },
  };
  if (o.logStore) {
    return pino(options, pino.multistream([
      { level: "trace", stream: destination ?? process.stdout },
      { level: "trace", stream: o.logStore.stream },
    ]));
  }
  return destination ? pino(options, destination) : pino(options);
}

/**
 * Closes the app on SIGINT/SIGTERM, then runs `stop` (the packages' shutdown, in reverse boot
 * order). A second signal exits at once. Returns a function that removes the handlers.
 */
export function onShutdownSignals(
  close: () => Promise<void>,
  log: Pick<Logger, "info" | "error">,
  exit: (code: number) => void = (code) => process.exit(code),
): () => void {
  let stopping = false;
  const handler = (signal: NodeJS.Signals) => {
    if (stopping) return exit(1);
    stopping = true;
    log.info({ signal }, "shutting down");
    close().then(
      () => exit(0),
      (err: unknown) => {
        log.error({ err }, "shutdown failed");
        exit(1);
      },
    );
  };
  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}
