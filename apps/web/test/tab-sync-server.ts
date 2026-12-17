import type { TabLayoutDto } from "@polvo/shared";

import { ApiError } from "../src/api/client";
import type { TabLayout } from "../src/layout/panes/tree";

/**
 * A tab-layout server for sync tests whose requests go in two phases, as on a real network: `exec`
 * runs a request on the server (a PUT is applied, failed, refused, or applied with its answer lost;
 * a GET reads the server then), and `deliver` hands its answer to the client. So the order the
 * server applies writes and the order the client hears of them can differ.
 */

export type Outcome = "ok" | "fail" | "lost" | "refuse";

export interface Req {
  kind: "get" | "put";
  layout: TabLayout | null;
  keepalive: boolean;
  /** Send order (PUTs and GETs share it). */
  order: number;
  phase: "req" | "res";
  outcome: Outcome;
  dto: TabLayoutDto | null;
  resolve: (dto: TabLayoutDto) => void;
  reject: (err: Error) => void;
}

const failure = (status: number) =>
  new ApiError(status, status ? "x" : "network_error", "no answer");

export function phasedServer(start: {
  rev: number;
  layout: TabLayout | null;
  /** The stored row is at `rev` but unreadable: GET says rev 0, the next PUT answers rev + 1. */
  unreadable?: boolean;
  /** A PUT of a layout this says yes to is refused with a 413 when it runs. */
  refuses?: (layout: TabLayout) => boolean;
}) {
  let rev = start.rev;
  let layout = start.layout;
  let unreadable = start.unreadable ?? false;
  let order = 0;
  const reqs: Req[] = [];
  /** PUT send orders in the order the server applied them. */
  const applied: number[] = [];
  let lastWriter: "local" | "remote" | null = null;
  const dto = (): TabLayoutDto =>
    unreadable || layout === null
      ? { rev: 0, updatedAt: null, layout: null }
      : { rev, updatedAt: "t", layout };

  function request(kind: "get" | "put", l: TabLayout | null, keepalive: boolean) {
    return new Promise<TabLayoutDto>((resolve, reject) => {
      reqs.push({
        kind,
        layout: l,
        keepalive,
        order: ++order,
        phase: "req",
        outcome: "ok",
        dto: null,
        resolve,
        reject,
      });
    });
  }

  return {
    get: () => request("get", null, false),
    put: (l: TabLayout, o: { keepalive: boolean }) => request("put", l, o.keepalive),
    reqs,
    /** Runs request `i` on the server. */
    exec(i: number, outcome: Outcome = "ok"): void {
      const r = reqs[i]!;
      r.phase = "res";
      if (r.kind === "get") {
        r.outcome = outcome === "ok" ? "ok" : "fail";
        r.dto = dto();
        return;
      }
      const refused = start.refuses?.(r.layout!) ?? false;
      r.outcome = refused ? "refuse" : outcome;
      if (r.outcome === "ok" || r.outcome === "lost") {
        rev++;
        layout = r.layout;
        unreadable = false;
        applied.push(r.order);
        lastWriter = "local";
        r.dto = { rev, updatedAt: "t", layout };
      }
    },
    /** Hands request `i`'s answer to the client (it must have run). */
    deliver(i: number): void {
      const [r] = reqs.splice(i, 1);
      if (!r) return;
      if (r.outcome === "ok") r.resolve(r.dto!);
      else if (r.outcome === "refuse") r.reject(failure(413));
      else r.reject(failure(0));
    },
    /** Another device writes. */
    remote(l: TabLayout): void {
      rev++;
      layout = l;
      unreadable = false;
      lastWriter = "remote";
    },
    get state() {
      return { rev, layout, unreadable, applied, lastWriter };
    },
  };
}

export type PhasedServer = ReturnType<typeof phasedServer>;

/** Index of the first request matching, or -1. */
export function find(server: PhasedServer, match: (r: Req) => boolean): number {
  return server.reqs.findIndex(match);
}
