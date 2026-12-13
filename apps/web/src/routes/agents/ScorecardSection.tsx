import { PR_QUALITY_RUBRIC_V1 } from "@polvo/shared";
import type { AgentScorecardDto, AgentScorecardRow } from "@polvo/shared";
import { Banner, Button, SegmentedControl, SkeletonList, StatusPill } from "@polvo/ui";
import { useState } from "react";

import { useAgentScorecard } from "../../api/agentProfile";

const periods = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
];
const measures = {
  startToOpenMs: "Start to open",
  openToMergeMs: "Open to merge",
  runMs: "Builder run time",
  postedRounds: "Posted review rounds",
  deliveredFindings: "Delivered ledger findings",
  ownerRequests: "Owner requests",
  veroRequests: "Vero requests",
};
const sizes = { S: "Size S", M: "Size M", L: "Size L", unknown: "Unknown Size" };
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const day = (stamp: string) => date.format(new Date(stamp));

function metric(key: string, value: number | null): string {
  if (value === null) return "Not measured";
  if (!key.endsWith("Ms")) return String(value);
  if (value === 0) return "0 min";
  const minutes = Math.round(value / 60_000);
  if (minutes < 1) return "<1 min";
  return minutes < 60 ? `${minutes} min` : `${(minutes / 60).toFixed(1)} h`;
}

function Totals({ data }: { data: AgentScorecardDto }) {
  const groups = [
    ["All sizes", data.totals.all],
    ...Object.entries(data.totals.bySize).map(
      ([size, group]) => [sizes[size as keyof typeof sizes], group] as const,
    ),
  ] as const;
  return (
    <details>
      <summary>Window totals</summary>
      <ul className="agent-scorecard__totals">
        {groups.map(([label, group]) => (
          <li key={label}>
            <strong>{label}</strong>
            <p>
              {group.pulls} merged {group.pulls === 1 ? "PR" : "PRs"}
            </p>
            <dl className="agent-scorecard__facts">
              {Object.entries(measures).map(([key, name]) => {
                const sample = group.measures[key as keyof typeof measures];
                return (
                  <div key={key}>
                    <dt>{name}</dt>
                    <dd>
                      {metric(key, sample.samples ? sample.sum : null)}
                      {sample.samples > 0 ? ` · ${sample.samples} measured` : ""}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Quality({ row }: { row: AgentScorecardRow }) {
  const delta = row.quality?.staticDelta;
  const defects = row.escapedDefects;
  const scores =
    row.quality?.rubricVersion === PR_QUALITY_RUBRIC_V1.version ? row.quality.rubricScores : null;
  return (
    <>
      <p>
        {delta
          ? `Static checks: warnings added ${delta.warningsAdded ?? "not measured"}, warnings removed ${delta.warningsRemoved ?? "not measured"}, large files grown ${delta.largeFilesGrown}, cross-package edges added ${delta.crossPackageEdgesAdded ?? "not measured"}, cycles added ${delta.cyclesAdded ?? "not measured"}`
          : "Static checks: Not measured"}
      </p>
      <dl className="agent-scorecard__facts">
        {PR_QUALITY_RUBRIC_V1.dimensions.map((dimension) => {
          const score = scores?.[dimension.id as keyof NonNullable<typeof scores>];
          const level = dimension.levels.find((anchor) => anchor.level === score?.level);
          return (
            <div key={dimension.id}>
              <dt>{dimension.title}</dt>
              <dd>
                {score && level
                  ? `${score.level} · ${level.label} · ${score.reason}`
                  : "Not measured"}
              </dd>
            </div>
          );
        })}
      </dl>
      {defects && defects.links.length > 0 ? (
        <details>
          <summary>
            {defects.count} escaped {defects.count === 1 ? "defect" : "defects"}
          </summary>
          <ul>
            {defects.links.map((link) => (
              <li key={link.url}>
                <a href={link.url} target="_blank" rel="noreferrer">
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
          {defects.links.length < defects.count && (
            <p>Showing {defects.links.length} evidence links.</p>
          )}
        </details>
      ) : (
        <p>
          {defects
            ? `${defects.count} escaped ${defects.count === 1 ? "defect" : "defects"}`
            : "Escaped defects: Not measured"}
        </p>
      )}
    </>
  );
}

function Pulls({ rows }: { rows: AgentScorecardRow[] }) {
  return (
    <ol className="agent-scorecard__pulls">
      {rows.map((row) => {
        const values = { ...row.speed, ...row.reviews };
        return (
          <li key={`${row.repo}#${row.number}`}>
            <h3>
              <a
                href={`https://github.com/${row.repo}/pull/${row.number}`}
                target="_blank"
                rel="noreferrer"
              >
                {row.repo}#{row.number}
              </a>
            </h3>
            <p>
              Merged {day(row.mergedAt)} · {sizes[row.size]}
            </p>
            <dl className="agent-scorecard__facts agent-scorecard__facts--metrics">
              {Object.entries(measures).map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{metric(key, values[key as keyof typeof measures])}</dd>
                </div>
              ))}
            </dl>
            <Quality row={row} />
          </li>
        );
      })}
    </ol>
  );
}

export function ScorecardSection({ agentId }: { agentId: string }) {
  const [days, setDays] = useState("30");
  const [history, setHistory] = useState<string[]>([]);
  const query = useAgentScorecard(agentId, Number(days), history.at(-1));
  const data = query.data;
  return (
    <section className="agents-group agent-scorecard" aria-labelledby="ap-scorecard">
      <h2 className="agents-group__title" id="ap-scorecard">
        Scorecard
      </h2>
      <div className="agent-block">
        <SegmentedControl
          aria-label="Scorecard period"
          options={periods}
          value={days}
          onValueChange={(value) => {
            setDays(value);
            setHistory([]);
          }}
        />
        {query.isPending && <SkeletonList label="Loading scorecard" />}
        {query.isError && (
          <Banner
            tone="danger"
            title="Couldn't load the scorecard."
            action={
              <Button size="sm" onClick={() => void query.refetch()}>
                Try again
              </Button>
            }
          />
        )}
        {data && (
          <>
            <div className="agent-scorecard__window">
              <span>
                {day(data.window.from)} to {day(data.window.to)} UTC
              </span>
              {data.partial && <StatusPill tone="quiet">Partial coverage</StatusPill>}
            </div>
            {data.totals.all.pulls > 0 && <Totals data={data} />}
            {data.rows.length > 0 ? (
              <Pulls rows={data.rows} />
            ) : (
              <p className="agent-block__none">No verified merged pull requests in this period.</p>
            )}
            {(history.length > 0 || data.nextCursor) && (
              <div className="agent-scorecard__window">
                <Button
                  size="sm"
                  disabled={!history.length}
                  onClick={() => setHistory((previous) => previous.slice(0, -1))}
                >
                  Previous page
                </Button>
                <Button
                  size="sm"
                  disabled={!data.nextCursor}
                  onClick={() => {
                    const cursor = data.nextCursor;
                    if (cursor) setHistory((previous) => [...previous, cursor]);
                  }}
                >
                  Next page
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
