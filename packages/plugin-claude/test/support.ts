import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { harnessEventSchema, type HarnessEvent } from "@polvo/kernel";

import { createStreamState, mapClaudeMessage } from "../src/stream.js";

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
export const fixture = (name: string) => join(FIXTURES, name);

/** Parsed lines of a recorded stream. */
export const lines = (name: string): Record<string, unknown>[] =>
  readFileSync(fixture(`${name}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

/** The conversation id a fixture was recorded with. */
export const sessionOf = (name: string): string => {
  const first = lines(name).find((l) => typeof l.session_id === "string");
  return first!.session_id as string;
};

/** Maps a whole fixture, as a run that knew its conversation id up front. */
export function mapFixture(name: string, o: { priorCostMicrousd?: number } = {}): HarnessEvent[] {
  const state = createStreamState({
    conversationId: sessionOf(name),
    workdir: "/work/wt",
    priorCostMicrousd: o.priorCostMicrousd ?? 0,
  });
  const events = lines(name).flatMap((l) => mapClaudeMessage(l, state));
  for (const e of events) harnessEventSchema.parse(e);
  return events;
}

export const ofKind = <K extends HarnessEvent["kind"]>(events: HarnessEvent[], kind: K) =>
  events.filter((e): e is Extract<HarnessEvent, { kind: K }> => e.kind === kind);
