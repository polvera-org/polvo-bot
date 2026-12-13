import type { Redactor } from "@polvo/kernel";
import type { AgentScorecardDto } from "@polvo/shared";

import { clipText } from "../diagnostics/tools.js";
import type { createScorecard } from "../scorecard/index.js";

type Result = Awaited<ReturnType<ReturnType<typeof createScorecard>["read"]>>;

const evidenceUrl =
  /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/(?:issues|pull)\/[1-9][0-9]*$/;

/** Keep the same bounded page and cursor on HTTP and MCP, including when anchor text is long. */
export function scorecardDto(result: Result, redactor: Redactor): AgentScorecardDto {
  const line = (text: string, maxBytes: number) =>
    clipText(redactor.redact(text).replace(/\s+/g, " ").trim(), maxBytes);
  const dimension = (fact: { level: number; reason: string } | null | undefined) => {
    const level = ([1, 2, 3, 4] as const).find((n) => n === fact?.level);
    return fact && level ? { level, reason: line(fact.reason, 220) } : null;
  };
  return {
    ...result,
    rows: result.rows.map(({ quality, escapedDefects, ...row }) => {
      const delta = quality?.staticDelta;
      return {
        ...row,
        quality: quality
          ? {
              staticDelta: delta
                ? {
                    warningsAdded: delta.eslint?.warningsAdded ?? null,
                    warningsRemoved: delta.eslint?.warningsRemoved ?? null,
                    largeFilesGrown: delta.largeFilesGrown,
                    crossPackageEdgesAdded: delta.importGraph?.newCrossPackageEdges.length ?? null,
                    cyclesAdded: delta.importGraph?.newCycles.length ?? null,
                  }
                : null,
              rubricVersion: line(quality.rubricVersion, 64),
              rubricSha256: line(quality.rubricSha256, 80),
              rubricScores: {
                correctness_scope: dimension(quality.rubricScores?.dimensions["correctness_scope"]),
                simplicity: dimension(quality.rubricScores?.dimensions["simplicity"]),
                tests: dimension(quality.rubricScores?.dimensions["tests"]),
              },
            }
          : null,
        escapedDefects: escapedDefects
          ? {
              count: escapedDefects.length,
              links: escapedDefects
                .flatMap((defect) => {
                  const url = redactor.redact(defect.defectUrl);
                  return url.length <= 160 && evidenceUrl.test(url)
                    ? [{ label: line(defect.defectRef, 100), url }]
                    : [];
                })
                .slice(0, 3),
            }
          : null,
      };
    }),
  };
}
