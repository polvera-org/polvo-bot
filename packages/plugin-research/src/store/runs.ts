// Research runs (`rs_runs`). One research run is what one automation run works on: `collect` opens
// it under a run key and every later stage receives its id. Each stage's result is kept in
// `summary.stages.<stage>`, which is what makes a repeated stage write nothing new.
import type { Db } from "./db.js";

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

function toRun(r: Record<string, unknown>): ResearchRun {
  const summary = (r.summary ?? {}) as { stages?: ResearchRun["stages"] };
  return {
    id: Number(r.id),
    startedAt: new Date(r.started_at as string),
    status: String(r.status),
    stages: summary.stages ?? {},
  };
}

/**
 * The research run for `key`, opened if there is none. Serialised per key with a transaction-scoped
 * advisory lock, so two attempts racing on one key share one run. Call inside `store.tx`.
 */
export async function openResearchRun(
  h: Db,
  o: { key: string; trigger: string; at: Date },
): Promise<{ run: ResearchRun; created: boolean }> {
  await h.sql("select pg_advisory_xact_lock(hashtext($1))", [`rs_runs:${o.key}`]);
  const [found] = await h.sql(
    `select id, started_at, status, summary from rs_runs
      where job = $1 and summary->>'runKey' = $2 order by id limit 1`,
    [RESEARCH_JOB, o.key],
  );
  if (found) return { run: toRun(found), created: false };
  const [row] = await h.sql(
    `insert into rs_runs (job, pulse_slot, trigger, summary)
     values ($1, $2, $3, jsonb_build_object('runKey', $4::text, 'stages', '{}'::jsonb))
     returning id, started_at, status, summary`,
    [RESEARCH_JOB, slotOf(o.at), o.trigger, o.key],
  );
  return { run: toRun(row!), created: true };
}

export async function getResearchRun(h: Db, id: number): Promise<ResearchRun | null> {
  const [row] = await h.sql(
    "select id, started_at, status, summary from rs_runs where id = $1 and job = $2",
    [id, RESEARCH_JOB],
  );
  return row ? toRun(row) : null;
}

/** Stores a finished stage. The last stage closes the run (`ok`). */
export async function saveStage(
  h: Db,
  id: number,
  stage: Stage,
  record: StageRecord,
): Promise<void> {
  const last = stage === STAGES.at(-1);
  await h.sql(
    `update rs_runs
        set summary = jsonb_set(coalesce(summary, '{}'::jsonb) || jsonb_build_object('stages', coalesce(summary->'stages', '{}'::jsonb)),
                                array['stages', $2::text], $3::jsonb, true),
            status = case when $4 then 'ok' else status end,
            finished_at = case when $4 then now() else finished_at end
      where id = $1`,
    [id, stage, JSON.stringify(record), last],
  );
}

/** Sum of one numeric stage count over the runs started since `since` (for daily allowances). */
export async function stageCountSince(
  h: Db,
  stage: Stage,
  count: string,
  since: Date,
): Promise<number> {
  const [row] = await h.sql<{ n: string }>(
    `select coalesce(sum((summary->'stages'->$1->'output'->'counts'->>$2)::numeric), 0) as n
       from rs_runs where job = $3 and started_at >= $4`,
    [stage, count, RESEARCH_JOB, since],
  );
  return Number(row?.n ?? 0);
}
