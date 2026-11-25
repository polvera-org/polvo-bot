// Research runs (`rs_runs`). One research run is what one automation run works on: `collect` opens
// it under a run key and every later stage receives its id. Each stage's result is kept in
// `summary.stages.<stage>`, which is what makes a repeated stage write nothing new.
import type { SpaceRef } from "@polvo/kernel";

import type { Store } from "./db.js";

export const RESEARCH_JOB = "research";
export const STAGES = ["collect", "enrich", "cluster", "corroborate", "score", "dossier"] as const;
export type Stage = (typeof STAGES)[number];

export interface StageRecord {
  output: Record<string, unknown>;
  costMicrousd: number;
  finishedAt: string;
}

export interface ResearchRun {
  id: number;
  startedAt: Date;
  status: string;
  stages: Partial<Record<Stage, StageRecord>>;
}

const SLOT_MS = 6 * 3_600_000;

/** Start of the 6-hour slot (UTC) containing `at`; `rs_runs.pulse_slot` is not null. */
export const slotOf = (at: Date): Date => new Date(Math.floor(at.getTime() / SLOT_MS) * SLOT_MS);

function toRun(r: { id: number; startedAt: Date; status: string; summary: unknown }): ResearchRun {
  const summary = (r.summary ?? {}) as { stages?: ResearchRun["stages"] };
  return { id: r.id, startedAt: r.startedAt, status: r.status, stages: summary.stages ?? {} };
}

/**
 * The research run for `key`, opened if there is none. Serialised per key, so two attempts racing
 * on one key share one run.
 */
export async function openResearchRun(
  store: Store,
  space: SpaceRef,
  o: { key: string; trigger: string; at: Date },
): Promise<{ run: ResearchRun; created: boolean }> {
  const { run, created } = await store.openResearchRunByKey(space, {
    job: RESEARCH_JOB,
    key: o.key,
    trigger: o.trigger,
    pulseSlot: slotOf(o.at),
  });
  return { run: toRun(run), created };
}

export async function getResearchRun(
  store: Store,
  space: SpaceRef,
  id: number,
): Promise<ResearchRun | null> {
  const row = await store.getResearchRunOfJob(space, RESEARCH_JOB, id);
  return row ? toRun(row) : null;
}

/** Stores a finished stage. The last stage closes the run (`ok`). */
export function saveStage(
  store: Store,
  space: SpaceRef,
  id: number,
  stage: Stage,
  record: StageRecord,
): Promise<void> {
  return store.saveResearchStage(space, { id, stage, record, last: stage === STAGES.at(-1) });
}

/** Sum of one numeric stage count over the runs started since `since` (for daily allowances). */
export function stageCountSince(
  store: Store,
  space: SpaceRef,
  o: { stage: Stage; count: string; since: Date },
): Promise<number> {
  return store.stageCountSince(space, { job: RESEARCH_JOB, ...o });
}
