import { AgentAvatar, Avatar } from "@polvo/ui";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { summary, type Member, type Team } from "./model";
import type { Joined } from "./useTeamEdit";

/** Room for one agent: its octopus, its name and one quiet word. */
const SLOT = 112;
const ROW = 132;
const AVATAR = 56;
/** From the top of a slot to just under its name, where a line leaves. */
const LINE_OUT = AVATAR + 34;
const OWNER_ROW = 92;
/** jsdom has no layout; tests and the first paint use this width. */
const FALLBACK_WIDTH = 720;

interface Spot {
  member: Member;
  x: number;
  y: number;
}

/** Where each agent sits, given the width. A tier wider than the room wraps onto a second row. */
export function placeTeam(tiers: Member[][], width: number, withOwner: boolean) {
  const perRow = Math.max(1, Math.floor(width / SLOT));
  const spots = new Map<string, Spot>();
  let y = withOwner ? OWNER_ROW : 8;
  for (const tier of tiers) {
    for (let start = 0; start < tier.length; start += perRow) {
      const row = tier.slice(start, start + perRow);
      const gap = Math.min(SLOT * 1.5, width / row.length);
      row.forEach((m, i) => {
        spots.set(m.id, { member: m, x: width / 2 + (i - (row.length - 1) / 2) * gap, y });
      });
      y += ROW;
    }
  }
  return { spots, height: y };
}

function curve(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(28, (y2 - y1) / 2);
  return `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`;
}

/**
 * The team as a family portrait: the owner on top, each agent below everyone who can ask it,
 * a soft line from asker to helper. Nobody drags anything into place; the layout follows the lines.
 * Tap (or Enter) opens the agent. On a wide screen with a mouse, dragging from one agent onto
 * another lets the first ask the second: an accelerator, never the only way.
 */
export function TeamPicture({
  team,
  ownerName,
  focusId,
  joined,
  onOpen,
  onConnect,
}: {
  team: Team;
  ownerName: string;
  /** The agent whose sheet is open: its lines stay lit. */
  focusId: string | null;
  joined: Joined | null;
  onOpen: (id: string) => void;
  onConnect: (fromId: string, toId: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  const [hover, setHover] = useState<string | null>(null);
  const [drag, setDrag] = useState<{
    from: string;
    x: number;
    y: number;
    over: string | null;
  } | null>(null);
  const dragStart = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null);
  const swallowClick = useRef(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => {
      const w = el.clientWidth;
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const withOwner = true;
  const { spots, height } = useMemo(
    () => placeTeam(team.tiers, width, withOwner),
    [team.tiers, width, withOwner],
  );
  const lit = drag?.from ?? hover ?? focusId;
  const ownerX = width / 2;
  const ownerBottom = 64;

  const local = (e: ReactPointerEvent | PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const agentUnder = (e: PointerEvent): string | null => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    return el?.closest<HTMLElement>("[data-agent-id]")?.dataset.agentId ?? null;
  };

  function onPointerDown(e: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    dragStart.current = { id, ...local(e), moved: false };
    const move = (ev: PointerEvent) => {
      const s = dragStart.current;
      if (!s) return;
      const p = local(ev);
      if (!s.moved && Math.hypot(p.x - s.x, p.y - s.y) < 8) return;
      s.moved = true;
      const over = agentUnder(ev);
      setDrag({ from: s.id, ...p, over: over !== s.id ? over : null });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const s = dragStart.current;
      dragStart.current = null;
      setDrag(null);
      if (!s?.moved) return;
      swallowClick.current = true;
      const to = agentUnder(ev);
      if (to && to !== s.id) onConnect(s.id, to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const lines = [...team.lines].sort((a, b) => {
    const rank = (l: (typeof team.lines)[number]) =>
      (l.inUse ? 2 : 0) + (lit && (l.fromAgentId === lit || l.toAgentId === lit) ? 1 : 0);
    return rank(a) - rank(b);
  });
  const roots = team.tiers[0] ?? [];
  const fromSpot = drag ? spots.get(drag.from) : undefined;

  return (
    <div
      className="team-picture"
      ref={box}
      style={{ height }}
      data-dragging={drag ? "" : undefined}
    >
      <svg
        className="team-picture__lines"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
        focusable="false"
      >
        {roots.map((m) => {
          const s = spots.get(m.id)!;
          if (m.helperOnly) return null;
          return (
            <path
              key={`owner-${m.id}`}
              className="team-line team-line--owner"
              d={curve(ownerX, ownerBottom, s.x, s.y - 4)}
            />
          );
        })}
        {lines.map((l) => {
          const a = spots.get(l.fromAgentId);
          const b = spots.get(l.toAgentId);
          if (!a || !b) return null;
          const on = lit !== null && (l.fromAgentId === lit || l.toAgentId === lit);
          const fresh = joined?.fromId === l.fromAgentId && joined.toId === l.toAgentId;
          return (
            <path
              key={l.id}
              className="team-line"
              data-lit={on || undefined}
              data-busy={l.inUse || undefined}
              data-fresh={fresh || undefined}
              d={curve(a.x, a.y + LINE_OUT, b.x, b.y - 4)}
            />
          );
        })}
        {drag && fromSpot ? (
          <path
            className="team-line team-line--draft"
            d={`M ${fromSpot.x} ${fromSpot.y + AVATAR / 2} L ${drag.x} ${drag.y}`}
          />
        ) : null}
      </svg>

      <div className="team-picture__owner" style={{ left: ownerX }}>
        <Avatar name={ownerName} size="lg" />
        <span className="team-picture__owner-name">You</span>
      </div>

      {[...spots.values()].map(({ member: m, x, y }) => {
        const busyFor = team.workingFor(m.id);
        const happy =
          joined !== null && (joined.fromId === m.id || joined.toId === m.id) ? "happy" : undefined;
        return (
          <button
            key={m.id}
            type="button"
            className="team-member"
            style={{ left: x, top: y }}
            data-agent-id={m.id}
            data-selected={focusId === m.id || undefined}
            data-target={drag?.over === m.id || undefined}
            aria-label={`${m.name}. ${summary(team, m)}`}
            onPointerDown={(e) => onPointerDown(e, m.id)}
            onPointerEnter={() => setHover(m.id)}
            onPointerLeave={() => setHover((h) => (h === m.id ? null : h))}
            onFocus={() => setHover(m.id)}
            onBlur={() => setHover((h) => (h === m.id ? null : h))}
            onClick={() => {
              if (swallowClick.current) {
                swallowClick.current = false;
                return;
              }
              onOpen(m.id);
            }}
          >
            <AgentAvatar
              seed={m.seed}
              size={AVATAR}
              state={busyFor ? "working" : "idle"}
              mood={happy}
            />
            <span className="team-member__name">{m.name}</span>
            {busyFor ? (
              <span className="team-member__tag team-busy-word">for {busyFor.name}</span>
            ) : m.helperOnly ? (
              <span className="team-member__tag">helper only</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
