/**
 * Multi-statement and transactional operations for `packages/automations`. The runner and the
 * trigger manager keep their decisions (plan, retry policy, budget checks) and run them inside
 * one transaction here; they reach the tables only through the `AutomationTx` they are handed,
 * a set of repository calls bound to that transaction. Nothing here exposes a handle or SQL.
 */
import { json } from "../codec.js";
import type { Db, SpaceRef } from "../db.js";
import { cancelApprovals } from "../repos/approvals.js";
import {
  addAutomationRunCost,
  automationSpendSince,
  createNodeRuns,
  finishAutomationRun,
  fireAutomation,
  getAutomation,
  getNodeRun,
  listActiveAutomationRuns,
  listNodeRuns,
  lockAutomationRun,
  startAutomationRun,
  updateNodeRun,
} from "../repos/automations.js";
import type { AutomationRun } from "../repos/automations.js";
import { nextSeq, now } from "../repos/conversation-rows.js";
import { getSpaceSettings } from "../repos/settings.js";
import { inSpaceTx, onLandlord, onSpace } from "../scope.js";
import { sql } from "../sql.js";

/** A public repository function: a space or a handle first, then its own arguments. */
type SpaceOp<A extends unknown[], R> = (target: SpaceRef | Db, ...args: A) => Promise<R>;

/** `fn` with its first argument fixed to `db`: the call joins `db`'s transaction. */
const bound =
  <A extends unknown[], R>(db: Db, fn: SpaceOp<A, R>) =>
  (...args: A): Promise<R> =>
    fn(db, ...args);

function txOf(db: Db) {
  return {
    getAutomation: bound(db, getAutomation),
    getSpaceSettings: bound(db, getSpaceSettings),
    automationSpendSince: bound(db, automationSpendSince),
    listActiveAutomationRuns: bound(db, listActiveAutomationRuns),
    fireAutomation: bound(db, fireAutomation),
    startAutomationRun: bound(db, startAutomationRun),
    finishAutomationRun: bound(db, finishAutomationRun),
    addAutomationRunCost: bound(db, addAutomationRunCost),
    createNodeRuns: bound(db, createNodeRuns),
    listNodeRuns: bound(db, listNodeRuns),
    getNodeRun: bound(db, getNodeRun),
    updateNodeRun: bound(db, updateNodeRun),
    cancelApprovals: bound(db, cancelApprovals),
  };
}

/** The automation repository calls available inside one of the transactions below. */
export type AutomationTx = ReturnType<typeof txOf>;

/** `fn` in one transaction on the space (a firing: the checks and the insert together). */
export function inAutomationTx<T>(
  space: SpaceRef,
  fn: (tx: AutomationTx) => Promise<T>,
): Promise<T> {
  return inSpaceTx(space, (db) => fn(txOf(db)));
}

/**
 * `fn` in one transaction that first locks the run row (9.3): plan, settle, cancel and orphan
 * recovery of one run never interleave. `run` is null when the run does not exist.
 */
export function inAutomationRunTx<T>(
  space: SpaceRef,
  runId: string,
  fn: (tx: AutomationTx, run: AutomationRun | null) => Promise<T>,
): Promise<T> {
  return inSpaceTx(space, async (db) => fn(txOf(db), await lockAutomationRun(db, runId)));
}

// ---------- test fixtures ----------
// The automations tests run against fake engine services that hand out ids of sessions, runs and
// messages; these write matching rows (once) so the automation tables' foreign keys hold.

/** A landlord user to own a test space. */
export function insertFixtureUser(u: { id: string; name: string; email: string }): Promise<void> {
  return onLandlord(async (db) => {
    const at = now(db.kind);
    await db.run(sql`
      INSERT INTO "user" (id, name, email, created_at, updated_at)
      VALUES (${u.id}, ${u.name}, ${u.email}, ${at}, ${at})`);
  });
}

/** A session row with a given id; nothing when it exists. */
export function insertFixtureSession(
  space: SpaceRef,
  s: {
    id: string;
    kind?: "chat" | "routine";
    agentId: string | null;
    automationId?: string;
    originKind?: string;
  },
): Promise<void> {
  return onSpace(space, async (db) => {
    const at = now(db.kind);
    await db.run(sql`
      INSERT INTO sessions (id, kind, agent_id, origin_kind, automation_id, last_activity_at,
        created_at, updated_at)
      VALUES (${s.id}, ${s.kind ?? "chat"}, ${s.agentId}, ${s.originKind ?? "owner"},
        ${s.automationId ?? null}, ${at}, ${at}, ${at})
      ON CONFLICT DO NOTHING`);
  });
}

/** A finished run row with a given id; nothing when it exists. */
export function insertFixtureRun(
  space: SpaceRef,
  r: { id: string; sessionId: string; agentId: string; harness: string; status: string },
): Promise<void> {
  return onSpace(space, async (db) => {
    const at = now(db.kind);
    await db.run(sql`
      INSERT INTO runs (id, session_id, seq, agent_id, harness, status, root_run_id, created_at,
        updated_at)
      VALUES (${r.id}, ${r.sessionId}, ${await nextSeq(db)}, ${r.agentId}, ${r.harness},
        ${r.status}, ${r.id}, ${at}, ${at})
      ON CONFLICT DO NOTHING`);
  });
}

/** A message row with a given id; nothing when it exists. */
export function insertFixtureMessage(
  space: SpaceRef,
  m: { id: string; sessionId: string; authorKind: string; text: string; card: unknown },
): Promise<void> {
  return onSpace(space, async (db) => {
    const at = now(db.kind);
    await db.run(sql`
      INSERT INTO messages (id, session_id, seq, author_kind, text, card, created_at, updated_at)
      VALUES (${m.id}, ${m.sessionId}, ${await nextSeq(db)}, ${m.authorKind}, ${m.text},
        ${m.card == null ? null : json<unknown>().enc(m.card, db.kind)}, ${at}, ${at})
      ON CONFLICT DO NOTHING`);
  });
}
