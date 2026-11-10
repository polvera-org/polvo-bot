// The live side of a run's event log, and the join between "stored" and "live" for a consumer
// that arrives at any moment (architecture 5.4, ported from dex's run hub). Because a batch is
// stored before it is published, joining keeps nothing in memory but the subscribers:
//
//   1. subscribe to the live feed and buffer what arrives
//   2. select rows with seq > after and send them
//   3. send what was buffered beyond the last row, then pass live events straight through
//   4. end after the terminal event
import { isTerminalRunState } from "@polvo/kernel";
import type { RunEvent, RunState, SpaceRef } from "@polvo/kernel";
import { getRun, listRunEvents } from "@polvo/db";

import { eventFromParts } from "../core/canonical.js";
import { inSpace } from "../core/context.js";
import { sleep } from "../core/util.js";

export interface EventSink {
  send(event: RunEvent): void;
  /** No more events will come: the run ended, or it is not being written by this process. */
  end(): void;
}

export interface Subscription {
  close(): void;
}

interface Sub {
  deliver(events: RunEvent[]): void;
  finish(): void;
}

const isTerminal = (e: RunEvent): boolean =>
  e.type === "run.status" && isTerminalRunState(e.status);

export class EventHub {
  private readonly live = new Map<string, Set<Sub>>();

  /** A run this process is writing. */
  open(runId: string): void {
    if (!this.live.has(runId)) this.live.set(runId, new Set());
  }

  isLive(runId: string): boolean {
    return this.live.has(runId);
  }

  /** Called by the run's log with each stored batch. */
  publish(runId: string, events: RunEvent[]): void {
    for (const sub of [...(this.live.get(runId) ?? [])]) sub.deliver(events);
  }

  /** The run's log is complete. Subscribers end once they have sent everything. */
  close(runId: string): void {
    const subs = this.live.get(runId);
    this.live.delete(runId);
    for (const sub of [...(subs ?? [])]) sub.finish();
  }

  /** The stored events of a run after `afterSeq`, in order. */
  async read(space: SpaceRef, runId: string, afterSeq = 0): Promise<RunEvent[]> {
    const rows = await inSpace(space, (db) => listRunEvents(db, runId, { afterSeq }));
    return rows.map((r) =>
      eventFromParts(r.runId, r.seq, r.type, r.data as Record<string, unknown>),
    );
  }

  /**
   * Replays from `afterSeq` and follows live. Null when the run does not exist in the space. The
   * sink sees every event after the cursor exactly once, in order, whenever it joins.
   */
  async subscribe(
    space: SpaceRef,
    runId: string,
    afterSeq: number,
    sink: EventSink,
  ): Promise<Subscription | null> {
    let run = await inSpace(space, (db) => getRun(db, runId));
    if (!run) return null;
    // A run row exists a moment before its log is opened here; give `start` that moment.
    for (
      let i = 0;
      i < 20 && !this.live.has(runId) && !isTerminalRunState(run.status as RunState);
      i++
    ) {
      await sleep(25);
      run = (await inSpace(space, (db) => getRun(db, runId))) ?? run;
    }

    let last = Math.max(0, afterSeq);
    let ended = false;
    let buffering = true;
    let finishWhenJoined = false;
    const buffer: RunEvent[] = [];
    const end = () => {
      if (ended) return;
      ended = true;
      this.live.get(runId)?.delete(sub);
      sink.end();
    };
    const send = (events: RunEvent[]) => {
      for (const e of events) {
        if (ended || e.seq <= last) continue;
        last = e.seq;
        sink.send(e);
        if (isTerminal(e)) end();
      }
    };
    const sub: Sub = {
      deliver(events) {
        if (buffering) buffer.push(...events);
        else send(events);
      },
      finish() {
        if (buffering) finishWhenJoined = true;
        else end();
      },
    };

    const subs = this.live.get(runId);
    subs?.add(sub);
    try {
      send(await this.read(space, runId, last));
    } catch (err) {
      subs?.delete(sub);
      throw err;
    }
    buffering = false;
    send(buffer);
    // Not written by this process (finished earlier, or orphaned by a crash): the rows are all there is.
    if (!subs || finishWhenJoined) end();
    return { close: end };
  }
}
