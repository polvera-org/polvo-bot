/*
 * Overview as the team chart, the one the app prints on its "Who can ask whom" screen
 * (apps/web/src/routes/team/TeamPicture.tsx, read-only): you on top as an ink disc, a dotted line
 * to the lead, then sky curves fanning out from one point under each agent to the helpers it can
 * ask. Printed on the page: no boxes. Each octopus wears what it is doing right now, with the
 * same in one word under its name. A line with work on it is thick, and a packet travels down it
 * while motion is on.
 *
 * The chart is laid out from its own box (team-model.ts, chartLayout), whose size the pane sets:
 * everything in it is placed in pixels and nothing in it can change that size, so the pane never
 * scrolls and never flickers.
 *
 * It takes plain data (`OfficeView`), so the app's own team can feed it later.
 */
import { StatusPill, usePolvoMotion, type PolvoExpression } from "@polvo/ui";
import { useState } from "react";

import type { CastId } from "../cast";
import { OFFICE } from "../content";
import { curve, px } from "../lib/geometry";
import { useBox } from "../lib/hooks";
import { Icon } from "../lib/icons";
import { Face } from "../screen/parts";

import { agentSentence, agentWord, chartLayout } from "./team-model";
import type { OfficeState, OfficeView } from "./view";

/** jsdom has no layout, and the first paint has not measured yet. */
const FALLBACK_BOX = { width: 680, height: 536 };

/** Each state is the engine's own expression: face, pose and glyph. */
const FACES: Record<OfficeState, PolvoExpression> = {
  idle: "idle",
  working: "working",
  needs: "needs",
  done: "done",
  failed: "failed",
  paused: "sleeping",
};

export function TeamChart({
  view,
  paused = false,
  onOpen,
}: {
  view: OfficeView;
  /** Off screen: nothing travels. */
  paused?: boolean;
  onOpen: (who: CastId) => void;
}) {
  const motion = usePolvoMotion();
  const [boxRef, box] = useBox<HTMLDivElement>();
  const [hover, setHover] = useState<CastId | null>(null);

  const words = new Map(view.agents.map((agent) => [agent.who, agentWord(agent, view)]));
  const l = chartLayout(view, box ?? FALLBACK_BOX, (who) => words.get(who) != null);
  const lead = view.agents.find((agent) => l.spots[agent.who].lead);

  /* lit and busy lines are drawn last, so they sit on top of the quiet ones */
  const lit = (line: OfficeView["lines"][number]) => line.from === hover || line.to === hover;
  const curves = [...view.lines]
    .sort((a, b) => (a.inUse ? 2 : 0) + (lit(a) ? 1 : 0) - (b.inUse ? 2 : 0) - (lit(b) ? 1 : 0))
    .map((line) => {
      const from = l.spots[line.from];
      const to = l.spots[line.to];
      return { line, d: curve(from.x, from.out, to.x, to.y - 6) };
    });

  return (
    <div
      ref={boxRef}
      className="chart"
      role="group"
      aria-label={OFFICE.label}
      data-testid="demo-chart"
      data-compact={l.compact || undefined}
    >
      {/* in a pane taller than the chart needs, it sits in the middle */}
      <div
        className="chart__sheet"
        style={{
          width: l.width,
          height: l.height,
          top: Math.max(0, ((box ?? FALLBACK_BOX).height - l.height) / 2),
        }}
      >
        <svg
          className="org__lines"
          width={l.width}
          height={l.height}
          viewBox={`0 0 ${l.width} ${l.height}`}
          aria-hidden="true"
          focusable="false"
        >
          {lead ? (
            <path
              className="org__owner"
              d={`M ${px(l.cx)} ${px(l.lineTop)} L ${px(l.cx)} ${px(l.spots[lead.who].y - 4)}`}
            />
          ) : null}
          {curves.map(({ line, d }) => (
            <path
              key={`${line.from}-${line.to}`}
              className={line.inUse ? "org__curve is-busy" : "org__curve"}
              data-line={`${line.from}-${line.to}`}
              data-lit={lit(line) || undefined}
              d={d}
            />
          ))}
        </svg>

        <p className="org__you" style={{ left: l.cx, top: l.top }}>
          <span className="you-dot" style={{ width: l.you, height: l.you }}>
            <Icon name="you" size={Math.round(l.you * 0.5)} />
          </span>
          <span className="org__role">{OFFICE.you}</span>
        </p>

        {view.agents.map((agent) => {
          const spot = l.spots[agent.who];
          const word = words.get(agent.who);
          return (
            <button
              key={agent.who}
              type="button"
              className="chart__agent"
              style={{ left: spot.x, top: spot.y, width: spot.width, height: spot.height }}
              data-agent={agent.who}
              data-state={agent.state}
              aria-label={agentSentence(agent, view)}
              onPointerEnter={() => setHover(agent.who)}
              onPointerLeave={() => setHover((now) => (now === agent.who ? null : now))}
              onFocus={() => setHover(agent.who)}
              onBlur={() => setHover((now) => (now === agent.who ? null : now))}
              onClick={() => onOpen(agent.who)}
            >
              <Face who={agent.who} size={spot.size} expression={FACES[agent.state]} />
              <b className={spot.lead ? "org__name org__name--lead" : "org__name"}>{agent.name}</b>
              {word ? (
                // The octopus already wears the state's glyph: words alone under the name.
                <StatusPill tone={word.tone} icon={null} className="chart__tag">
                  {word.text}
                </StatusPill>
              ) : null}
            </button>
          );
        })}

        {motion && !paused
          ? curves
              .filter(({ line }) => line.inUse)
              .map(({ line, d }) => (
                <span
                  key={`${line.from}-${line.to}`}
                  className="packet packet--loop"
                  style={{ offsetPath: `path("${d}")` }}
                  aria-hidden="true"
                />
              ))
          : null}
      </div>
    </div>
  );
}
