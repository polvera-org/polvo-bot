/**
 * Multi-statement and transactional operations for `packages/automations`. The runner and the
 * trigger manager keep their decisions (plan, retry policy, budget checks) and run them inside
 * one transaction here; they reach the tables only through the `AutomationTx` they are handed,
 * a set of repository calls bound to that transaction. Nothing here exposes a handle or SQL.
 */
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
import { getSpaceSettings } from "../repos/settings.js";
import { inSpaceTx } from "../scope.js";

/** `fn` with its first argument fixed to `db`: the call joins `db`'s transaction. */
const bound =
  <A extends unknown[], R>(db: Db, fn: (db: Db, ...args: A) => Promise<R>) =>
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
