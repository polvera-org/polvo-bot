// Held calls (architecture 7.3). An approval can take minutes and a delegated run longer, while a
// harness's MCP client gives up on a tool call after its own timeout. So no call is held past the
// run's `holdMs`: the work goes on, the call answers with a handle, and the host tool `wait`
// picks the result up later. While a call is held the run's idle timer is paused.
import { randomBytes } from "node:crypto";

import { errorMessage } from "@polvo/base";

import { raceTimeout } from "../core/util.js";
import type { RunScope } from "./scope.js";

/** What the proxy sends back for one tool call, before MCP framing. */
export interface ToolReply {
  /** The JSON (or wrapped text) the model reads. */
  text: string;
  isError: boolean;
}

export const PENDING_NOTE =
  "Still waiting. Call wait with this handle. Do not retry the original call and do not change files meanwhile.";

interface Job {
  runId: string;
  handle: string;
  work: Promise<ToolReply>;
}

const TIMED_OUT = Symbol("held");

export class Holds {
  private readonly jobs = new Map<string, Job>();

  /** Starts waiting on `work` for the run. Answers with the reply, or with a handle after `holdMs`. */
  async hold(scope: RunScope, work: Promise<ToolReply>): Promise<ToolReply> {
    const job: Job = { runId: scope.runId, handle: randomBytes(12).toString("hex"), work };
    // The work must never reject into nowhere once nobody waits on it.
    work.catch(() => undefined); // ignore: the caller awaits `work` and gets its failure
    return this.await(scope, job);
  }

  /** The host tool `wait`. A handle belongs to the run that got it. */
  async wait(scope: RunScope, handle: unknown): Promise<ToolReply> {
    const job = typeof handle === "string" ? this.jobs.get(handle) : undefined;
    if (!job || job.runId !== scope.runId)
      return {
        text: JSON.stringify({
          status: "error",
          message: "There is no pending call with that handle in this run.",
        }),
        isError: true,
      };
    return this.await(scope, job);
  }

  /** Forgets a run's handles when it ends. */
  dropRun(runId: string): void {
    for (const [handle, job] of this.jobs) if (job.runId === runId) this.jobs.delete(handle);
  }

  get pending(): number {
    return this.jobs.size;
  }

  private async await(scope: RunScope, job: Job): Promise<ToolReply> {
    scope.watchdog.pause();
    try {
      const reply = await raceTimeout(job.work, scope.holdMs, TIMED_OUT, scope.signal);
      if (reply !== TIMED_OUT) {
        this.jobs.delete(job.handle);
        return reply;
      }
      if (scope.signal.aborted) {
        this.jobs.delete(job.handle);
        return {
          text: JSON.stringify({ status: "error", message: "The run is ending." }),
          isError: true,
        };
      }
      this.jobs.set(job.handle, job);
      return {
        text: JSON.stringify({ status: "pending", handle: job.handle, note: PENDING_NOTE }),
        isError: false,
      };
    } catch (err) {
      this.jobs.delete(job.handle);
      return {
        text: JSON.stringify({
          status: "error",
          message: err instanceof Error ? errorMessage(err) : "The call failed.",
        }),
        isError: true,
      };
    } finally {
      scope.watchdog.resume();
    }
  }
}
