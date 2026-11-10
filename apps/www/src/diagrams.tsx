/*
 * The two diagrams, printed directly on the page: no boxes, no cards.
 *
 * OrgDiagram is the team picture: you, a dotted line to Polvo, and curves fanning out from one
 * point under Polvo to its agents. The geometry follows the app's own team picture
 * (apps/web/src/routes/team/TeamPicture.tsx): nodes are placed in pixels from the measured width
 * and the lines are an SVG laid over them. Work travels down the curves, results come back up.
 *
 * LoopDiagram is the loop every job runs: five steps round a ring and two gates where it waits
 * for you.
 *
 * With motion off both are still pictures: every line and every label, nothing travelling.
 */
import { PolvoCharacter, usePolvoMotion, type PolvoExpression } from "@polvo/ui";
import type { CSSProperties } from "react";

import { CAST } from "./cast";
import { LOOP, ORG_STEPS, TEAM } from "./content";
import { Beats } from "./demos";
import { useInView, useScript, useWidth } from "./hooks";
import { Icon } from "./icons";
import { beatAt, orgView, type OrgAgentId, type ScriptStep } from "./script";

/** jsdom has no layout, and the first paint has not measured yet. */
const FALLBACK_WIDTH = 720;

const px = (n: number) => Math.round(n * 10) / 10;

/** A soft S from a point down to a point: the same curve the app's team picture draws. */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(28, (y2 - y1) / 2);
  return `M ${px(x1)} ${px(y1)} C ${px(x1)} ${px(y1 + bend)}, ${px(x2)} ${px(y2 - bend)}, ${px(x2)} ${px(y2)}`;
}

export interface OrgLayout {
  width: number;
  height: number;
  /** The middle of the picture: you and Polvo sit on it. */
  cx: number;
  you: number;
  lead: number;
  avatar: number;
  slot: number;
  lineTop: number;
  lineBottom: number;
  leadTop: number;
  /** The one point under Polvo that every curve leaves from. */
  fanY: number;
  rowTop: number;
  /** The centre of each agent, left to right. */
  xs: number[];
}

/** Where everything in the team picture goes, for a given width. Four across, down to 280 px. */
export function orgLayout(measured: number, count = 4): OrgLayout {
  const width = Math.max(280, measured);
  const narrow = width < 560;
  const you = narrow ? 36 : 44;
  const lead = narrow ? 104 : 144;
  const avatar = narrow ? 54 : 84;
  const slot = Math.min(196, width / count);
  const cx = width / 2;
  const lineTop = you + 30;
  const lineBottom = lineTop + (narrow ? 34 : 46);
  const leadTop = lineBottom + 4;
  const fanY = leadTop + lead + 36;
  const rowTop = fanY + (narrow ? 80 : 108);
  const xs = Array.from({ length: count }, (_, i) => cx + (i - (count - 1) / 2) * slot);
  return {
    width,
    height: rowTop + avatar + 50,
    cx,
    you,
    lead,
    avatar,
    slot,
    lineTop,
    lineBottom,
    leadTop,
    fanY,
    rowTop,
    xs,
  };
}

function Packet({ path, up }: { path: string; up: boolean }) {
  const style: CSSProperties = { offsetPath: `path("${path}")` };
  return <span className={up ? "packet packet--up" : "packet"} style={style} />;
}

export function OrgDiagram() {
  const motion = usePolvoMotion();
  const [viewRef, inView] = useInView<HTMLElement>();
  const [boxRef, width] = useWidth<HTMLDivElement>(FALLBACK_WIDTH);
  const at = useScript(ORG_STEPS, motion && inView);
  const step = ORG_STEPS[at.index]!;
  const view = orgView(step.id, at.round);
  const l = orgLayout(width, TEAM.agents.length);

  const ownerPath = `M ${px(l.cx)} ${px(l.lineTop)} L ${px(l.cx)} ${px(l.lineBottom)}`;
  const curves = TEAM.agents.map((agent, i): { id: OrgAgentId; d: string } => ({
    id: agent.id,
    d: curve(l.cx, l.fanY, l.xs[i]!, l.rowTop - 6),
  }));
  const busy = (id: OrgAgentId) => motion && view.busy.includes(id);
  const run = `${at.round}-${step.id}`;

  return (
    <figure ref={viewRef} className="org-fig" data-step={motion ? step.id : "still"}>
      <div ref={boxRef} className="org" style={{ height: l.height }}>
        <svg
          className="org__lines"
          width={l.width}
          height={l.height}
          viewBox={`0 0 ${l.width} ${l.height}`}
          aria-hidden="true"
        >
          <path className="org__owner" d={ownerPath} />
          {curves.map((c) => (
            <path key={c.id} className={busy(c.id) ? "org__curve is-busy" : "org__curve"} d={c.d} />
          ))}
        </svg>

        <p className="org__you" style={{ left: l.cx, top: 0 }}>
          <span className="you-dot" style={{ width: l.you, height: l.you }}>
            <Icon name="you" size={Math.round(l.you * 0.5)} />
          </span>
          <span className="org__role">{TEAM.you}</span>
        </p>

        <p className="org__node" style={{ left: l.cx, top: l.leadTop, width: l.lead + 40 }}>
          <PolvoCharacter size={l.lead} expression={motion ? view.polvo : "idle"} label="" />
          <b className="org__name org__name--lead">{TEAM.lead}</b>
        </p>

        <ul className="org__row">
          {TEAM.agents.map((agent, i) => {
            const id: OrgAgentId = agent.id;
            const expression: PolvoExpression = busy(id) ? view.agent : "idle";
            return (
              <li
                key={agent.id}
                className="org__node"
                data-agent={agent.id}
                data-state={expression}
                style={{ left: l.xs[i], top: l.rowTop, width: l.slot }}
              >
                <PolvoCharacter spec={CAST[id]} size={l.avatar} expression={expression} label="" />
                <b className="org__name">{agent.name}</b>
                <span className="org__role">{agent.role}</span>
              </li>
            );
          })}
        </ul>

        {motion && view.ownerLine !== "none" ? (
          <Packet key={`you-${run}`} path={ownerPath} up={view.ownerLine === "up"} />
        ) : null}
        {motion && view.curves !== "none"
          ? curves
              .filter((c) => view.busy.includes(c.id))
              .map((c) => <Packet key={`${c.id}-${run}`} path={c.d} up={view.curves === "up"} />)
          : null}
      </div>
      <Beats beats={TEAM.beats} at={motion ? beatAt(ORG_STEPS, TEAM.beats, step.id) : -1} />
      <figcaption className="mock-cap">{TEAM.caption}</figcaption>
    </figure>
  );
}

/* ------------------------------------------------------------------ */
/* The loop                                                            */
/* ------------------------------------------------------------------ */

const LOOP_STEPS: readonly ScriptStep[] = LOOP.stages.map((stage) => ({
  id: stage.id,
  seconds: stage.gate ? 2.8 : 2.2,
}));

export interface LoopLayout {
  size: number;
  height: number;
  cx: number;
  cy: number;
  radius: number;
  node: number;
  polvo: number;
  /** Each stage's place on the ring, clockwise from the top, and the angle it sits at. */
  points: { x: number; y: number; angle: number }[];
}

export function loopLayout(measured: number, count: number): LoopLayout {
  const size = Math.min(540, Math.max(280, measured));
  const narrow = size < 440;
  const node = narrow ? 42 : 56;
  const radius = size / 2 - (narrow ? 46 : 66);
  const cx = size / 2;
  const cy = radius + node / 2 + 6;
  const points = Array.from({ length: count }, (_, i) => {
    const angle = -90 + (i * 360) / count;
    const rad = (angle * Math.PI) / 180;
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad), angle };
  });
  return {
    size,
    height: cy + radius + node / 2 + 30,
    cx,
    cy,
    radius,
    node,
    polvo: narrow ? 88 : 132,
    points,
  };
}

export function LoopDiagram() {
  const motion = usePolvoMotion();
  const [viewRef, inView] = useInView<HTMLDivElement>();
  const [boxRef, width] = useWidth<HTMLDivElement>(FALLBACK_WIDTH);
  const at = useScript(LOOP_STEPS, motion && inView);
  const stages = LOOP.stages;
  const count = stages.length;
  /* with motion off no step is "now": the picture shows the whole loop at rest */
  const active = motion ? at.index : -1;
  const now = active >= 0 ? stages[active] : undefined;
  const l = loopLayout(width, count);
  const turn = ((at.round * count + at.index) * 360) / count;
  const frame = { "--node": `${l.node}px` } as CSSProperties;

  return (
    <div ref={viewRef} className="loop" data-step={now?.id ?? "still"}>
      <div ref={boxRef} className="loop__fit">
        <div className="loop__ring" style={{ ...frame, width: l.size, height: l.height }}>
          <svg
            className="loop__lines"
            width={l.size}
            height={l.height}
            viewBox={`0 0 ${l.size} ${l.height}`}
            aria-hidden="true"
          >
            <circle className="loop__track" cx={px(l.cx)} cy={px(l.cy)} r={px(l.radius)} />
            {l.points.map((point, i) => {
              /* an arrowhead half-way to the next step: the loop runs clockwise */
              const mid = ((point.angle + 180 / count) * Math.PI) / 180;
              const x = l.cx + l.radius * Math.cos(mid);
              const y = l.cy + l.radius * Math.sin(mid);
              return (
                <path
                  key={stages[i]!.id}
                  className="loop__arrow"
                  d="M -4 -5 L 4 0 L -4 5 Z"
                  transform={`translate(${px(x)} ${px(y)}) rotate(${px(point.angle + 180 / count + 90)})`}
                />
              );
            })}
          </svg>

          {motion ? (
            <span
              className="loop__hand"
              style={{ left: l.cx, top: l.cy, transform: `rotate(${px(turn)}deg)` }}
            >
              <span className="loop__marker" style={{ top: -l.radius }} />
            </span>
          ) : null}

          <div className="loop__centre" style={{ left: l.cx, top: l.cy }}>
            <PolvoCharacter size={l.polvo} expression={now?.state ?? "idle"} label="" />
            {now ? (
              <p className={now.gate ? "loop__now loop__now--gate" : "loop__now"}>
                {now.gate ? LOOP.gateWaiting : now.label}
              </p>
            ) : null}
          </div>

          <ol className="loop__nodes" aria-hidden="true">
            {stages.map((stage, i) => {
              const point = l.points[i]!;
              const passed = stage.gate && active > i;
              const cls = [
                "loop__node",
                stage.gate && "loop__node--gate",
                i === active && "is-on",
                passed && "is-passed",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <li key={stage.id} className={cls} style={{ left: px(point.x), top: px(point.y) }}>
                  <span className="loop__dot">
                    {stage.gate ? (
                      <Icon name={passed ? "check" : "alert"} size={Math.round(l.node * 0.5)} />
                    ) : (
                      <Icon
                        name={stage.icon ?? "plan"}
                        size={Math.round(l.node * 0.46)}
                        weight="regular"
                      />
                    )}
                  </span>
                  {stage.gate ? (
                    <span className="you-dot loop__you">
                      <Icon name="you" size={12} />
                    </span>
                  ) : null}
                  <span className="loop__label">{stage.label}</span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <ol className="loop__list">
        {stages.map((stage, i) => (
          <li
            key={stage.id}
            className={[stage.gate && "is-gate", i === active && "is-on"].filter(Boolean).join(" ")}
          >
            <h3>
              {stage.gate ? (
                <span className="gate-mark">
                  <Icon name="alert" size={13} />
                </span>
              ) : null}
              {stage.label}
            </h3>
            <p>{stage.text}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
