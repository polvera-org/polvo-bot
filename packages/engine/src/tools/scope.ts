// What the proxy knows about a run: who is calling, what it may use, where its events go. One
// scope per run, reachable only through the run's bearer token (architecture 7.1).
import { randomBytes } from "node:crypto";

import type { Grants, Origin, RunComputer, SpaceRef } from "@polvo/kernel";

import type { RunMeter } from "../budget/index.js";
import type { SpaceRuntime } from "../core/context.js";
import type { RunLog } from "../events/index.js";

export interface RunScope {
  space: SpaceRef;
  rt: SpaceRuntime;
  runId: string;
  sessionId: string;
  /** Null for a session outside any thread (a delegated child, a node's session). */
  threadId: string | null;
  agentId: string;
  agentName: string;
  rootRunId: string;
  parentRunId: string | null;
  /**
   * The agents this run works for above itself, root first: empty for a run of its own. Unset
   * for a delegated run whose callers are not known: then only workspace-wide rules apply.
   */
  callerAgentIds?: string[];
  depth: number;
  origin: Origin;
  /** Snapshot taken when the run was created. A grant change applies to the next run. */
  grants: Grants;
  /** The child's cwd: the session checkout or its scratch folder. */
  workdir: string;
  /** Null in a scratch session. */
  checkoutPath: string | null;
  workspaceId: string | null;
  harnessId: string;
  /** How long one tool call may be held before it is answered with a handle. */
  holdMs: number;
  /** The harness sends its permission prompts to the `permission` tool. */
  permissionTool: boolean;
  /**
   * The harness's adapter asks through `RunPermissions` (ACP, `capabilities.hostPrompts`). Without
   * `permissionTool` too, the `permission` tool is neither listed nor served (review M2).
   */
  hostPrompts?: boolean;
  /**
   * The run works without asking (design 9.3), set from the gate's answer before the harness
   * starts. Its harness asks nothing, so the `permission` tool is neither listed nor served: the
   * model could otherwise raise approval cards of its own, and an "always allow" on one would
   * become a rule for the agent's next runs.
   */
  autonomous?: boolean;
  /**
   * A computer run (agent's computer design 2), set from the engine's decision before the harness
   * starts. With `box`, the proposal and GitHub chat tools are neither listed nor served (design
   * 7): the run does that work with git and gh. Absent or null: a standard run.
   */
  computer?: RunComputer | null;
  /**
   * Profile "untrusted" (unvetted content, design 6.1): the run gets no host tools. Its harness is
   * given no tool server; tools that act for the space also refuse a scope marked so.
   */
  untrusted?: boolean;
  log: RunLog;
  meter: RunMeter;
  /** The run's idle timer. Paused while the proxy holds a call for the run. */
  watchdog: { pause(): void; resume(): void };
  /** Aborted when the run begins to end. Held calls and tools stop waiting. */
  signal: AbortSignal;
}

export interface IssuedToken {
  /** 64 hex characters. Goes to the harness in a private file and to the egress proxy; never on argv, never in a log. */
  token: string;
  revoke(): void;
}

export class ScopeRegistry {
  private readonly byTokens = new Map<string, RunScope>();
  private readonly byRuns = new Map<string, RunScope>();

  issue(scope: RunScope): IssuedToken {
    const token = randomBytes(32).toString("hex");
    this.byTokens.set(token, scope);
    this.byRuns.set(scope.runId, scope);
    return {
      token,
      revoke: () => {
        this.byTokens.delete(token);
        if (this.byRuns.get(scope.runId) === scope) this.byRuns.delete(scope.runId);
      },
    };
  }

  byToken(token: string): RunScope | undefined {
    return this.byTokens.get(token);
  }

  byRun(runId: string): RunScope | undefined {
    return this.byRuns.get(runId);
  }

  get size(): number {
    return this.byTokens.size;
  }
}
