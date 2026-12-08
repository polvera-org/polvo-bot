/*
 * The team picture, printed directly on the page: no boxes, no cards.
 *
 * You, a dotted line to Ori, and curves fanning out from one point under Ori to its agents.
 * The geometry follows the app's own team picture (apps/web/src/routes/team/TeamPicture.tsx):
 * nodes are placed in pixels from the measured width and the lines are an SVG laid over them.
 * Work travels down the curves, results come back up.
 *
 * With motion off it is a still picture: every line and every label, nothing travelling.
 */
import { usePolvoMotion, type PolvoExpression } from "@polvo/ui";
import type { CSSProperties } from "react";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import { ORG_STEPS, TEAM } from "../content";
import { curve, px } from "../lib/geometry";
import { useInView, useScript, useWidth } from "../lib/hooks";
import { Icon } from "../lib/icons";
import { beatAt } from "../lib/script";
import { Beats } from "../screen/Beats";

import { orgView, type OrgAgentId } from "./org-view";

/** jsdom has no layout, and the first paint has not measured yet. */
const FALLBACK_WIDTH = 720;

export interface OrgLayout {
  width: number;
  height: number;
  /** The middle of the picture: you and Ori sit on it. */
  cx: number;
  you: number;
  lead: number;
  avatar: number;
  slot: number;
  lineTop: number;
  lineBottom: number;
  leadTop: number;
  /** The one point under Ori that every curve leaves from. */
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
          <Character
            seed={CAST_SEEDS.polvo}
            size={l.lead}
            expression={motion ? view.polvo : "idle"}
            label=""
          />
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
                <Character seed={CAST_SEEDS[id]} size={l.avatar} expression={expression} label="" />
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
