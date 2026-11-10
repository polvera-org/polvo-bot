// `slack_post`'s own record of what it sent, by idempotency key (architecture 9.3: "slack_post
// first checks its own sent-log by key"). Slack's chat.postMessage takes no idempotency key, so
// this is what stops a retried automation step from posting twice.
//
// The kernel offers plugins no storage of their own yet, so the store is an interface: the
// default keeps the log in memory (lost on restart), and the host can pass a durable one through
// `createSlackPlugin({ sentLog })`.
import type { SpaceRef } from "@polvo/kernel";

export interface SentEntry {
  externalId: string;
  at: string;
}

export interface SentLog {
  get(key: string): Promise<SentEntry | undefined>;
  put(key: string, entry: SentEntry): Promise<void>;
}

/** One log per space. */
export type SentLogFactory = (space: SpaceRef) => SentLog;

/** An in-memory log that keeps the latest `max` keys. */
export function createMemorySentLog(max = 5_000): SentLog {
  const entries = new Map<string, SentEntry>();
  return {
    get: (key) => Promise.resolve(entries.get(key)),
    put(key, entry) {
      entries.delete(key);
      entries.set(key, entry);
      while (entries.size > max) entries.delete(entries.keys().next().value!);
      return Promise.resolve();
    },
  };
}

/** The default: one memory log per space, held by the plugin instance. */
export function memorySentLogs(): SentLogFactory {
  const logs = new Map<string, SentLog>();
  return (space) => {
    let log = logs.get(space.id);
    if (!log) logs.set(space.id, (log = createMemorySentLog()));
    return log;
  };
}
