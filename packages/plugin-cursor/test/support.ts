import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { harnessEventSchema, type HarnessEvent } from "@polvo/kernel";

import { createStreamState, flushStream, mapCursorMessage } from "../src/stream.js";

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
export const fixture = (name: string) => join(FIXTURES, name);

export const lines = (name: string): Record<string, unknown>[] =>
  readFileSync(fixture(`${name}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

/** The chat id a fixture was written with. */
export const sessionOf = (name: string): string =>
  lines(name).find((l) => typeof l.session_id === "string")!.session_id as string;

/** Maps a whole fixture as a run that did not know its chat id up front. */
export function mapFixture(
  name: string,
  o: { partialOutput?: boolean; conversationId?: string | null } = {},
): HarnessEvent[] {
  const state = createStreamState({
    conversationId: o.conversationId ?? null,
    workdir: "/work/project",
    partialOutput: o.partialOutput ?? false,
  });
  const events = [...lines(name).flatMap((l) => mapCursorMessage(l, state)), ...flushStream(state)];
  for (const e of events) harnessEventSchema.parse(e);
  return events;
}

export const ofKind = <K extends HarnessEvent["kind"]>(events: HarnessEvent[], kind: K) =>
  events.filter((e): e is Extract<HarnessEvent, { kind: K }> => e.kind === kind);
