// Small helpers for tests that start harness runs or read run logs.
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { buildHarnessEnv } from "../harness/env.js";
import {
  DEFAULT_RUN_LIMITS,
  isTerminalRunState,
  type HarnessEvent,
  type HarnessExit,
  type RunHandle,
  type RunRequest,
} from "../points/harness.js";
import { runEventSchema, type RunEvent } from "../points/run-events.js";

/** Reads a run to its end. */
export async function collectRun(
  handle: RunHandle,
): Promise<{ events: HarnessEvent[]; exit: HarnessExit }> {
  const events: HarnessEvent[] = [];
  for await (const ev of handle.events) events.push(ev);
  return { events, exit: await handle.exit };
}

/**
 * A complete RunRequest over fresh temp directories (workdir, home, runDir under one root), with
 * an env built from nothing. Remove the directories with `removeRunDirs` when done.
 */
export function tempRunRequest(over: Partial<RunRequest> = {}): RunRequest {
  const root = mkdtempSync(join(tmpdir(), "polvo-run-"));
  const [workdir, home, runDir] = ["work", "home", "run"].map((name) => {
    const path = join(root, name);
    mkdirSync(path);
    return path;
  }) as [string, string, string];
  return {
    runId: randomUUID(),
    prompt: "Say hello.",
    attachments: [],
    workdir,
    home,
    runDir,
    conversationId: null,
    model: null,
    instructions: "You are a test agent.",
    skills: [],
    mcp: null,
    permission: "edit",
    network: false,
    env: buildHarnessEnv({ home }),
    limits: { ...DEFAULT_RUN_LIMITS, killGraceMs: 300, maxCostMicrousd: 5_000_000 },
    priorCostMicrousd: 0,
    runAs: null,
    ...over,
  };
}

/** Removes the temp root that `tempRunRequest` created. */
export function removeRunDirs(req: RunRequest): void {
  rmSync(join(req.workdir, ".."), { recursive: true, force: true });
}

/** Every file under `dir`, relative, sorted. Missing directory: empty. */
export function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((d) => !d.isDirectory())
      .map((d) => join(d.parentPath, d.name).slice(dir.length + 1))
      .sort();
  } catch {
    return [];
  }
}

/**
 * The invariants every writer of a run log keeps (architecture 5.2), as readable problems. Empty:
 * the log is well formed. Pass `complete: false` for a log that is still being written.
 */
export function checkRunLog(events: RunEvent[], o: { complete?: boolean } = {}): string[] {
  const problems: string[] = [];
  const complete = o.complete ?? true;
  if (events.length === 0) return complete ? ["the log is empty"] : [];

  events.forEach((ev, i) => {
    const parsed = runEventSchema.safeParse(ev);
    if (!parsed.success)
      problems.push(
        `event ${i + 1}: ${parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`,
      );
    if (ev.seq !== i + 1)
      problems.push(
        `event ${i + 1}: seq is ${ev.seq}, expected ${i + 1} (seq starts at 1 and has no gaps)`,
      );
    if (ev.runId !== events[0]!.runId)
      problems.push(`event ${i + 1}: runId differs from the first event`);
  });

  const first = events[0]!;
  if (first.type !== "run.status" || first.status !== "queued")
    problems.push("the first event must be run.status queued");

  const terminalAt = events.findIndex(
    (e) => e.type === "run.status" && isTerminalRunState(e.status),
  );
  if (terminalAt !== -1 && terminalAt !== events.length - 1)
    problems.push("nothing may follow the terminal run.status");
  if (complete && terminalAt === -1)
    problems.push("the log does not end with a terminal run.status");
  if (terminalAt > 0 && events[terminalAt - 1]!.type !== "report")
    problems.push("report must come immediately before the terminal run.status");
  if (events.filter((e) => e.type === "report").length > 1) problems.push("more than one report");

  const openTools = new Map<string, string>();
  const openText = new Set<string>();
  events.forEach((ev, i) => {
    if (ev.type === "tool.started") {
      if (openTools.has(ev.toolCallId))
        problems.push(`event ${i + 1}: tool call ${ev.toolCallId} started twice`);
      openTools.set(ev.toolCallId, ev.name);
    } else if (ev.type === "tool.finished") {
      if (!openTools.has(ev.toolCallId))
        problems.push(`event ${i + 1}: tool.finished for ${ev.toolCallId} without tool.started`);
      openTools.delete(ev.toolCallId);
    } else if (ev.type === "tool.progress" || ev.type === "tool.updated") {
      if (!openTools.has(ev.toolCallId))
        problems.push(`event ${i + 1}: ${ev.type} for ${ev.toolCallId} outside its call`);
    } else if (ev.type === "text.delta") {
      openText.add(ev.messageId);
    } else if (ev.type === "text.done") {
      if (!openText.has(ev.messageId))
        problems.push(`event ${i + 1}: text.done for ${ev.messageId} without text.delta`);
      openText.delete(ev.messageId);
    } else if (ev.type === "segment.started" && i !== 1) {
      problems.push(`event ${i + 1}: segment.started must be the second event of the run`);
    }
  });
  if (terminalAt !== -1) {
    for (const [id, name] of openTools)
      problems.push(`tool call ${id} (${name}) has no tool.finished before the terminal status`);
  }
  return problems;
}

/** Throws with every problem `checkRunLog` finds. */
export function assertRunLog(events: RunEvent[], o: { complete?: boolean } = {}): void {
  const problems = checkRunLog(events, o);
  if (problems.length) throw new Error(`run log is not well formed:\n- ${problems.join("\n- ")}`);
}
