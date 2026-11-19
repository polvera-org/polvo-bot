/*
 * The drawing of the office on the reef: rocks, rooms and props as flat polygons, one SVG per
 * layer. Nothing here can be pressed and none of it is said to a screen reader; `office.tsx`
 * lays the octopuses, the rooms and the buoys over it as HTML.
 */
import type { ReactNode } from "react";

import type { CastId } from "./cast";
import type { FolderId } from "./content";
import { TAB_MAX, fitLabel, type OfficeLayout, type Pt, type Tile } from "./office-model";
import type { OfficeAgentView, OfficeState, OfficeView } from "./script";

const n = (value: number) => Math.round(value * 10) / 10;
const pts = (...points: Pt[]) => points.map((p) => `${n(p[0])},${n(p[1])}`).join(" ");
const lerp = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const up = (p: Pt, by: number): Pt => [p[0], p[1] - by];
/** The four corners of a rock's top: back, right, front, left. */
const corners = ({ c, r }: Tile) => ({
  T: [c[0], c[1] - r[1]] as Pt,
  R: [c[0] + r[0], c[1]] as Pt,
  B: [c[0], c[1] + r[1]] as Pt,
  L: [c[0] - r[0], c[1]] as Pt,
});

/** A rock: two flat sides that run off the bottom of the picture, a pale lip, and its top. */
function Pillar({ tile, room, layout }: { tile: Tile; room?: boolean; layout: OfficeLayout }) {
  const d = corners(tile);
  const bottom = layout.height + 40;
  const lip = 9 * layout.unit;
  const down = (p: Pt): Pt => [p[0], bottom];
  return (
    <>
      <polygon className="office__side-l" points={pts(d.L, d.B, down(d.B), down(d.L))} />
      <polygon className="office__side-r" points={pts(d.B, d.R, down(d.R), down(d.B))} />
      <polygon className="office__lip-l" points={pts(d.L, d.B, up(d.B, -lip), up(d.L, -lip))} />
      <polygon className="office__lip-r" points={pts(d.B, d.R, up(d.R, -lip), up(d.B, -lip))} />
      <polygon
        className={room ? "office__floor" : "office__rock"}
        points={pts(d.T, d.R, d.B, d.L)}
      />
      {room
        ? [0.33, 0.66].map((t) => (
            <path
              key={t}
              className="office__tile"
              d={`M${pts(lerp(d.L, d.T, t))}L${pts(lerp(d.B, d.R, t))}M${pts(lerp(d.L, d.B, t))}L${pts(lerp(d.T, d.R, t))}`}
            />
          ))
        : null}
    </>
  );
}

/**
 * The two back walls of a folder's room. The left one wears the folder's tab, cut as wide as the
 * name needs and no wider than `TAB_MAX` of the wall; past that the name is cut with an ellipsis
 * (the whole name is in the room's sentence).
 */
function Walls({
  tile,
  name,
  layout,
  children,
}: {
  tile: Tile;
  name: string;
  layout: OfficeLayout;
  /** What hangs on the right wall, drawn flat and skewed onto it. */
  children: ReactNode;
}) {
  const d = corners(tile);
  const u = layout.unit;
  const h = layout.wall;
  const rx = tile.r[0];
  const slope = (d.T[1] - d.L[1]) / rx;
  const angle = (Math.atan2(d.T[1] - d.L[1], rx) * 180) / Math.PI;
  const size = n(Math.max(7.5, 11 * u + 1));
  const pad = 4 * u + 2;
  const slant = 3 * u + 2;
  const tab = size + 7 * u + 3;
  const start = 0.08;
  const label = fitLabel(name, size, TAB_MAX * rx - 2 * pad - 2 * slant);
  const span = Math.max(0.3, (label.width + 2 * pad + 2 * slant) / rx);
  const a = lerp(d.L, d.T, start);
  const b = lerp(d.L, d.T, start + span);
  const e0 = lerp(a, b, slant / (span * rx));
  const e1 = lerp(a, b, 1 - slant / (span * rx));
  const at = up([e0[0] + pad, e0[1] + slope * pad], h + (tab - size * 0.72) / 2);
  const art = up(lerp(d.T, d.R, 0.3), h * 0.78);
  const lamp = up(d.T, h);
  return (
    <>
      <polygon
        className="office__wall-l"
        points={pts(
          d.L,
          d.T,
          up(d.T, h),
          up(b, h),
          up(e1, h + tab),
          up(e0, h + tab),
          up(a, h),
          up(d.L, h),
        )}
      />
      <polygon className="office__wall-r" points={pts(d.T, d.R, up(d.R, h), up(d.T, h))} />
      <polyline
        className="office__wall-top"
        points={pts(
          up(d.L, h),
          up(a, h),
          up(e0, h + tab),
          up(e1, h + tab),
          up(b, h),
          up(d.T, h),
          up(d.R, h),
        )}
      />
      <text
        className="office__tab-name"
        style={{ fontSize: size }}
        transform={`translate(${n(at[0])} ${n(at[1])}) skewY(${n(angle)})`}
      >
        {label.text}
      </text>
      <g
        className="office__art"
        transform={`translate(${n(art[0])} ${n(art[1])}) skewY(${n(-angle)}) scale(${n(u)})`}
      >
        {children}
      </g>
      <line className="office__post" x1={lamp[0]} y1={lamp[1]} x2={lamp[0]} y2={lamp[1] - 14 * u} />
      <circle className="office__lamp" cx={lamp[0]} cy={lamp[1] - 19 * u} r={6 * u} />
    </>
  );
}

/** A desk in front of whoever sits at it; its screen takes the colour of the state. */
function Desk({ x, y, state, u }: { x: number; y: number; state: OfficeState; u: number }) {
  const h = 11 * u;
  const d = corners({ c: [x, y - h], r: [30 * u, 12 * u] });
  const sx = x + 2 * u;
  const sy = y - h - 3 * u;
  return (
    <g data-screen={state}>
      <polygon className="office__desk-side" points={pts(d.L, d.B, up(d.B, -h), up(d.L, -h))} />
      <polygon className="office__desk-side" points={pts(d.B, d.R, up(d.R, -h), up(d.B, -h))} />
      <polygon className="office__desk" points={pts(d.T, d.R, d.B, d.L)} />
      <polygon
        className="office__screen"
        points={pts(
          [sx - 13 * u, sy - 5 * u],
          [sx + 11 * u, sy + 5 * u],
          [sx + 11 * u, sy - 13 * u],
          [sx - 13 * u, sy - 23 * u],
        )}
      />
    </g>
  );
}

/** Stepping stones from one rock down to the next: the way work goes. */
function Stones({ from, to, count, u }: { from: Pt; to: Pt; count: number; u: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => {
        const d = corners({ c: lerp(from, to, (i + 1) / (count + 1)), r: [17 * u, 7 * u] });
        const t = 7 * u;
        return (
          <g key={i}>
            <polygon
              className="office__lip-r"
              points={pts(d.L, d.B, d.R, up(d.R, -t), up(d.B, -t), up(d.L, -t))}
            />
            <polygon className="office__rock" points={pts(d.T, d.R, d.B, d.L)} />
          </g>
        );
      })}
    </>
  );
}

/** Under an octopus: where it touches the floor, and for the two loud states a pad, a ring and a flag. */
function Marks({ agent, layout }: { agent: OfficeAgentView; layout: OfficeLayout }) {
  const { x, y, size } = layout.agents[agent.who];
  const k = size / 100;
  if (agent.state !== "needs" && agent.state !== "failed") {
    return <ellipse className="office__contact" cx={x} cy={y} rx={30 * k} ry={9 * k} />;
  }
  const fx = x + 48 * k;
  const top = y + 2 * k - 66 * k;
  return (
    <g className="office__mark" data-mark={agent.state}>
      <ellipse className="office__ring" cx={x} cy={y} rx={62 * k} ry={21 * k} />
      <ellipse className="office__pad" cx={x} cy={y} rx={46 * k} ry={16 * k} />
      <line className="office__pole" x1={fx} y1={y + 2 * k} x2={fx} y2={top} />
      <path
        className="office__flag"
        d={`M${n(fx)} ${n(top)}l${n(26 * k)} ${n(8 * k)}l${n(-26 * k)} ${n(8 * k)}z`}
      />
    </g>
  );
}

/** The dotted lime line from a buoy at the surface down to whoever asks. */
function Tether({ who, layout }: { who: CastId; layout: OfficeLayout }) {
  const { x, y, size } = layout.agents[who];
  const k = size / 100;
  const bx = layout.buoys[who];
  const top = layout.waterline + 12 * layout.unit;
  return (
    <path
      className="office__tether"
      d={`M${n(bx)} ${n(top)}C${n(bx)} ${n((top + y) / 2)} ${n(x + 70 * k)} ${n(y - 150 * k)} ${n(x + 48 * k)} ${n(y - 64 * k)}`}
    />
  );
}

const Svg = ({
  layout,
  front,
  children,
}: {
  layout: OfficeLayout;
  /** Drawn over the octopuses. */
  front?: boolean;
  children: ReactNode;
}) => (
  <svg
    className={front ? "office__art-layer office__art-layer--front" : "office__art-layer"}
    width={layout.width}
    height={layout.height}
    viewBox={`0 0 ${layout.width} ${layout.height}`}
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
);

const POSTERS: Record<FolderId, ReactNode> = {
  /* a page being laid out */
  "studio-site": (
    <>
      <rect x="-18" y="-16" width="38" height="30" rx="2" />
      <path d="M-12 -9h26M-12 -3h14M-12 3h20M4 -3h10v12h-10z" />
    </>
  ),
  /* a week on a grid */
  "class-plans": (
    <>
      <rect x="-16" y="-14" width="34" height="28" rx="2" />
      <path d="M-16 -6h34M-5 -6v20M7 -6v20M-16 4h34" />
    </>
  ),
};

/** What a layer's drawing needs: where things are, and what the job is doing. */
export interface ArtProps {
  layout: OfficeLayout;
  view: OfficeView;
}

const agentOf = (view: OfficeView, who: CastId) => view.agents.find((agent) => agent.who === who)!;
const asks = (view: OfficeView, who: CastId) => view.asks.some((ask) => ask.who === who);
const waterlineOf = ({ width: W, waterline: surf }: OfficeLayout) =>
  `M-60 ${n(surf + 2)}Q${n(W * 0.25)} ${n(surf - 3)} ${n(W * 0.5)} ${n(surf + 1)}T${W + 60} ${n(surf)}`;

/** Far: the air, one gentle waterline, and a reef a tone under the water. */
export function FarArt({ layout }: { layout: OfficeLayout }) {
  const { width: W, height: H } = layout;
  const waterline = waterlineOf(layout);
  return (
    <Svg layout={layout}>
      <path
        className="office__far"
        d={`M-60 ${H + 60}V${n(H * 0.66)}L${n(W * 0.05)} ${n(H * 0.52)}L${n(W * 0.17)} ${n(H * 0.52)}L${n(W * 0.23)} ${n(H * 0.68)}L${n(W * 0.36)} ${n(H * 0.68)}L${n(W * 0.42)} ${n(H * 0.47)}L${n(W * 0.52)} ${n(H * 0.47)}L${n(W * 0.58)} ${n(H * 0.63)}L${n(W * 0.73)} ${n(H * 0.63)}L${n(W * 0.79)} ${n(H * 0.5)}L${n(W * 0.91)} ${n(H * 0.5)}L${n(W * 0.97)} ${n(H * 0.7)}L${W + 60} ${n(H * 0.7)}V${H + 60}Z`}
      />
      <path className="office__air" d={`${waterline}V-60H-60Z`} />
      <path className="office__waterline" d={waterline} />
    </Svg>
  );
}

/** Back: your boat, and the lead's rock, the highest. */
export function BackArt({ layout, view }: ArtProps) {
  const { tiles, waterline: surf, you, unit: u } = layout;
  const lead = corners(tiles.lookout);
  return (
    <Svg layout={layout}>
      <path
        className="office__hull"
        d={`M${n(you.cx - 50 * u)} ${n(surf - 9 * u)}H${n(you.cx + 50 * u)}L${n(you.cx + 38 * u)} ${n(surf + 11 * u)}H${n(you.cx - 38 * u)}Z`}
      />
      <path
        className="office__rope"
        d={`M${n(you.cx + 26 * u)} ${n(surf + 12 * u)}Q${n(you.cx + 46 * u)} ${n((surf + tiles.lookout.c[1]) / 2)} ${n(tiles.lookout.c[0] + 70 * u)} ${n(tiles.lookout.c[1] + 6 * u)}`}
      />
      <Pillar tile={tiles.lookout} layout={layout} />
      {/* the lead's seat: a shell, paper behind the sky body */}
      <g
        transform={`translate(${n(tiles.lookout.c[0])} ${n(tiles.lookout.c[1] - 6 * u)}) scale(${n(u)})`}
      >
        <path className="office__seat" d="M-62 0C-74 -62 -40 -104 0 -104C40 -104 74 -62 62 0Z" />
        <path
          className="office__seat-rib"
          d="M0 -6V-100M-22 -4L-34 -90M22 -4L34 -90M-42 -4L-58 -62M42 -4L58 -62"
        />
      </g>
      <Marks agent={agentOf(view, "polvo")} layout={layout} />
      <Stones
        from={lerp(lead.L, lead.B, 0.35)}
        to={[tiles.open.c[0] + 60 * u, tiles.open.c[1] - tiles.open.r[1]]}
        count={3}
        u={u}
      />
      <Stones
        from={lerp(lead.R, lead.B, 0.35)}
        to={[
          tiles["class-plans"].c[0] - 60 * u,
          tiles["class-plans"].c[1] - tiles["class-plans"].r[1],
        ]}
        count={3}
        u={u}
      />
      {asks(view, "polvo") ? <Tether who="polvo" layout={layout} /> : null}
    </Svg>
  );
}

/** A crate of loose pages: no folder here, a scratch copy. */
function Crate({ x, y, u }: { x: number; y: number; u: number }) {
  return (
    <g transform={`translate(${n(x)} ${n(y)}) scale(${n(u)})`}>
      <polygon className="office__desk-side" points="-18,0 0,8 0,24 -18,16" />
      <polygon className="office__desk-side" points="0,8 18,0 18,16 0,24" />
      <polygon className="office__desk" points="-18,0 0,-8 18,0 0,8" />
      <rect
        className="office__page"
        x="-8"
        y="-16"
        width="10"
        height="13"
        rx="1"
        transform="rotate(-12)"
      />
      <rect
        className="office__page"
        x="2"
        y="-14"
        width="10"
        height="13"
        rx="1"
        transform="rotate(9)"
      />
    </g>
  );
}

/** Near: the team's rocks and the folders' rooms. */
export function NearArt({
  layout,
  view,
  roomClass,
}: ArtProps & { roomClass: (id: FolderId) => string }) {
  const { tiles, unit: u } = layout;
  const studio = corners(tiles["studio-site"]);
  const nook = corners(tiles.nook);
  /* the part of the studio's rock that is the back wall of the step under it */
  const share = (x: number) => (x - studio.L[0]) / tiles["studio-site"].r[0];
  return (
    <Svg layout={layout}>
      <Pillar tile={tiles.open} layout={layout} />
      <Crate x={tiles.open.c[0] - 62 * u} y={tiles.open.c[1] + 4 * u} u={u} />
      <Marks agent={agentOf(view, "scout")} layout={layout} />
      <g className={roomClass("class-plans")}>
        <Pillar tile={tiles["class-plans"]} room layout={layout} />
        <Walls tile={tiles["class-plans"]} name="class-plans" layout={layout}>
          {POSTERS["class-plans"]}
        </Walls>
        <Marks agent={agentOf(view, "juno")} layout={layout} />
      </g>
      <g className={roomClass("studio-site")}>
        <Pillar tile={tiles["studio-site"]} room layout={layout} />
        <Walls tile={tiles["studio-site"]} name="studio-site" layout={layout}>
          {POSTERS["studio-site"]}
        </Walls>
        {/* one folder on two floors: the step under the room is cut into its rock */}
        <polygon
          className="office__wall-l"
          points={pts(
            lerp(studio.L, studio.B, share(nook.T[0])),
            lerp(studio.L, studio.B, share(nook.R[0])),
            nook.R,
            nook.T,
          )}
        />
        <Pillar tile={tiles.nook} room layout={layout} />
        <Stones
          from={[
            lerp(studio.L, studio.B, 0.66)[0] + 10 * u,
            lerp(studio.L, studio.B, 0.66)[1] + 6 * u,
          ]}
          to={[nook.R[0] - 10 * u, nook.R[1] - 8 * u]}
          count={2}
          u={u}
        />
        <Marks agent={agentOf(view, "pixel")} layout={layout} />
        <Marks agent={agentOf(view, "quill")} layout={layout} />
      </g>
    </Svg>
  );
}

/** In front of whoever sits there: the desks, then the lines up to the buoys. */
export function FrontArt({ layout, view }: ArtProps) {
  const u = layout.unit;
  return (
    <Svg layout={layout} front>
      {(["juno", "pixel", "quill"] as const).map((who) => (
        <Desk
          key={who}
          x={layout.agents[who].x - (who === "quill" ? 4 * u : 0)}
          y={layout.agents[who].y + (who === "quill" ? 18 : 20) * u}
          state={agentOf(view, who).state}
          u={u}
        />
      ))}
      {view.asks
        .filter((ask) => ask.who !== "polvo")
        .map((ask) => (
          <Tether key={ask.who} who={ask.who} layout={layout} />
        ))}
    </Svg>
  );
}
