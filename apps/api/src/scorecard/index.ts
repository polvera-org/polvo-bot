import { listScorecardObservations } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import { createEvidenceCache } from "./evidence.js";
import { metricsOf, readLocalMetrics, startedOf } from "./metrics.js";
import { compareRows, cursorOf, windowOf } from "./window.js";
import type { ScorecardInput } from "./window.js";
import type { LocalMetrics } from "./metrics.js";

export { InvalidScorecardWindow } from "./window.js";
export type { ScorecardInput } from "./window.js";

const PAGE_SIZE = 20;
const LOCAL_CONCURRENCY = 5;
type Size = "S" | "M" | "L" | "unknown";

type Row = {
  repo: string;
  number: number;
  createdAt: string;
  mergedAt: string;
  mergeSha: string;
  size: Size;
} & Omit<ReturnType<typeof metricsOf>, "partial">;

const MEASURES = [
  "startToOpenMs",
  "openToMergeMs",
  "runMs",
  "postedRounds",
  "deliveredFindings",
  "ownerRequests",
  "veroRequests",
] as const;
type Measure = (typeof MEASURES)[number];

function totalsOf(rows: Row[]) {
  const group = (items: Row[]) => ({
    pulls: items.length,
    measures: Object.fromEntries(
      MEASURES.map((measure) => {
        const values = items
          .map((row) => ({ ...row.speed, ...row.reviews })[measure])
          .filter((value) => value !== null);
        return [
          measure,
          { sum: values.reduce((sum, value) => sum + value, 0), samples: values.length },
        ];
      }),
    ) as Record<Measure, { sum: number; samples: number }>,
  });
  return {
    all: group(rows),
    bySize: {
      S: group(rows.filter((row) => row.size === "S")),
      M: group(rows.filter((row) => row.size === "M")),
      L: group(rows.filter((row) => row.size === "L")),
      unknown: group(rows.filter((row) => row.size === "unknown")),
    },
  };
}

type Deps = Omit<Parameters<typeof createEvidenceCache>[0], "observations"> & {
  observations?: Parameters<typeof createEvidenceCache>[0]["observations"];
  metrics?: (
    ...args: Parameters<typeof readLocalMetrics>
  ) => LocalMetrics | null | Promise<LocalMetrics | null>;
};

/** The caller supplies an already-authorized target. Each read applies that target after evidence resolution. */
export function createScorecard(deps: Deps = {}) {
  const now = deps.now ?? Date.now;
  const getEvidence = createEvidenceCache({
    ...deps,
    observations: deps.observations ?? listScorecardObservations,
  });
  const metrics = deps.metrics ?? readLocalMetrics;
  return {
    async read(space: SpaceRef, agentId: string, input: ScorecardInput = {}) {
      const window = windowOf(space.id, agentId, input, now());
      const snapshot = await getEvidence(space);
      const from = Date.parse(window.from);
      const to = Date.parse(window.to);
      const selected = snapshot.items.filter(({ claim, merge }) => {
        const at = Date.parse(merge.mergedAt);
        return claim.agentId === agentId && at >= from && at < to;
      });
      const rows: Row[] = [];
      let partial = snapshot.partial;
      for (let i = 0; i < selected.length; i += LOCAL_CONCURRENCY) {
        const batch = await Promise.all(
          selected.slice(i, i + LOCAL_CONCURRENCY).map(async (item) => {
            const { merge } = item;
            const started = startedOf(item);
            const end = new Date(merge.mergedAt);
            let local: Awaited<ReturnType<typeof metrics>> = null;
            try {
              local = await metrics(space, item, started ? { from: started, to: end } : null);
            } catch {
              // ignore: expose partial metrics while keeping the verified merge visible.
            }
            const facts = metricsOf(item, started, local);
            const { repo, number, createdAt, mergedAt, mergeSha, size } = merge;
            return {
              partial: facts.partial,
              row: {
                repo,
                number,
                createdAt,
                mergedAt,
                mergeSha,
                size: size.status === "verified" ? size.value : "unknown",
                speed: facts.speed,
                reviews: facts.reviews,
                quality: facts.quality,
                escapedDefects: facts.escapedDefects,
              },
            } satisfies { partial: boolean; row: Row };
          }),
        );
        for (const item of batch) {
          rows.push(item.row);
          partial ||= item.partial;
        }
      }
      rows.sort(compareRows);
      const after = window.after;
      const remaining = after ? rows.filter((row) => compareRows(row, after) > 0) : rows;
      const page = remaining.slice(0, PAGE_SIZE);
      return {
        window: { from: window.from, to: window.to },
        partial,
        rows: page,
        totals: totalsOf(rows),
        nextCursor:
          remaining.length > PAGE_SIZE ? cursorOf(space.id, agentId, window, page.at(-1)!) : null,
      };
    },
  };
}
