import type { AgentScorecardDto, AgentScorecardRow } from "@polvo/shared";

import { AGENT } from "./ids";

const day = 86_400_000;
const to = Date.parse("2026-12-01T00:00:00Z");
const date = (before: number) => new Date(to - before * day).toISOString();

const speed = { startedAt: date(6), startToOpenMs: day, openToMergeMs: day, runMs: 7_200_000 };
const reviews = { postedRounds: 2, deliveredFindings: 1, ownerRequests: null, veroRequests: null };
const row: AgentScorecardRow = {
  repo: "acme/app",
  number: 37,
  mergeSha: "a".repeat(40),
  createdAt: date(5),
  mergedAt: date(4),
  size: "M",
  speed,
  reviews,
  quality: {
    staticDelta: null,
    rubricVersion: "v1",
    rubricSha256: "b".repeat(64),
    rubricScores: {
      correctness_scope: { level: 3, reason: "The release paths use the same validation." },
      simplicity: { level: 4, reason: "The patch reuses the existing reader." },
      tests: { level: 3, reason: "The fixtures cover the two failure states." },
    },
  },
  escapedDefects: {
    count: 1,
    links: [{ label: "acme/app#42", url: "https://github.com/acme/app/issues/42" }],
  },
};

function measures(included: boolean): AgentScorecardDto["totals"]["all"] {
  const tally = (value: number | null) => ({
    sum: included ? (value ?? 0) : 0,
    samples: included && value !== null ? 1 : 0,
  });
  return {
    pulls: included ? 1 : 0,
    measures: {
      startToOpenMs: tally(speed.startToOpenMs),
      openToMergeMs: tally(speed.openToMergeMs),
      runMs: tally(speed.runMs),
      postedRounds: tally(reviews.postedRounds),
      deliveredFindings: tally(reviews.deliveredFindings),
      ownerRequests: tally(null),
      veroRequests: tally(null),
    },
  };
}

export function demoScorecard(agentId: string, days: number): AgentScorecardDto {
  const shown = agentId === AGENT.polLesson;
  return {
    window: { from: date(days), to: date(0) },
    partial: shown,
    rows: shown ? [row] : [],
    totals: {
      all: measures(shown),
      bySize: {
        S: measures(false),
        M: measures(shown),
        L: measures(false),
        unknown: measures(false),
      },
    },
    nextCursor: null,
  };
}
