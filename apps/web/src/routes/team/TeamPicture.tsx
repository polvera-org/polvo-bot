import { UserIcon } from "@phosphor-icons/react/dist/csr/User";
import { AgentAvatar, Icon, StatusPill, usePolvoMotion, type StatusTone } from "@polvo/ui";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { memberNow, summary, type LiveOf, type Member, type MemberNow, type Team } from "./model";
import type { Joined } from "./useTeamEdit";

/** The word under a name, in the kit's status look: lime for your turn, flame for a failure. */
const TAG_TONE: Record<MemberNow["tone"], StatusTone> = {
  working: "working",
  "needs-you": "needs",
  failed: "failed",
  quiet: "quiet",
};

/** jsdom has no layout; tests and the first paint use this width. */
const FALLBACK_WIDTH = 720;
/** Under this width the picture is the phone's: smaller octopuses, four across. */
const NARROW = 560;

const px = (n: number) => Math.round(n * 10) / 10;

/** A soft S from a point down to a point: the same curve the landing page's team picture draws. */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(28, (y2 - y1) / 2);
  return `M ${px(x1)} ${px(y1)} C ${px(x1)} ${px(y1 + bend)}, ${px(x2)} ${px(y2 - bend)}, ${px(x2)} ${px(y2)}`;
}

export interface Spot {
  member: Member;
  /** The middle of the agent, and the top of its octopus. */
  x: number;
  y: number;
  /** The octopus, in pixels. */
  size: number;
  /** Room for the octopus, its name and one quiet word. */
  width: number;
  /** The one agent on top, drawn large: the one you talk to first. */
  lead: boolean;
  /** The point under its name that every line to a helper leaves from. */
  out: number;
}

export interface TeamLayout {
  width: number;
  height: number;
  narrow: boolean;
  /** The middle of the picture: you sit on it. */
  cx: number;
  /** The ink disc that is you, in pixels. */
  you: number;
  /** Where your dotted line starts, under the word "You". */
  lineTop: number;
  spots: Map<string, Spot>;
}

/**
 * Where everything in the team picture goes, for a given width. You on top; under you the agents
 * nobody else asks; each helper below everyone who can ask it. One agent alone on top is the
 * lead and is drawn large, like Polvo on the landing page. A row wider than the room wraps onto
 * a second row of the same tier. Short names go four across down to 280 px; a tier with a long
 * word in a name takes fewer per row, so no name is broken in the middle of a word.
 *
 * `hasWord` says whether an agent has a word under its name right now ("for Iza", "Needs you").
 * Room for that word is always kept, so nothing moves when a state changes; only the point its
 * own lines leave from sits closer to the name when there is no word.
 */
export function placeTeam(
  tiers: Member[][],
  measured: number,
  hasWord: (m: Member) => boolean = () => true,
): TeamLayout {
  const width = Math.max(280, measured);
  const narrow = width < NARROW;
  const you = narrow ? 36 : 44;
  const avatar = narrow ? 54 : 80;
  const leadSize = narrow ? 100 : 132;
  const minSlot = narrow ? 80 : 124;
  const cx = width / 2;
  const lineTop = you + 30;
  const soloLead = tiers[0]?.length === 1;
  /* one lead hangs from a short straight line; several agents need room for the lines to fan */
  const ownerDrop = soloLead ? (narrow ? 34 : 46) : narrow ? 60 : 84;
  const tierDrop = narrow ? 66 : 92;
  const tagLine = narrow ? 14 : 15.5;

  const spots = new Map<string, Spot>();
  let y = lineTop + ownerDrop + 4;
  let bottom = y;
  tiers.forEach((tier, t) => {
    const lead = t === 0 && soloLead;
    const size = lead ? leadSize : avatar;
    const nameLine = lead ? 25 : narrow ? 18.5 : 19.5;
    /* how wide a letter of the name runs, to know when a name takes two lines */
    const letter = lead ? 11 : narrow ? 8 : 8.6;
    const longestWord = Math.max(
      0,
      ...tier.flatMap((m) => m.name.split(/\s+/).map((word) => word.length)),
    );
    const perRow = Math.max(1, Math.floor(width / Math.max(minSlot, longestWord * letter + 12)));
    let out = y;
    for (let start = 0; start < tier.length; start += perRow) {
      const row = tier.slice(start, start + perRow);
      const slot = lead ? Math.min(width, size + 80) : Math.min(196, width / row.length);
      const linesOf = (m: Member) =>
        Math.min(2, Math.max(1, Math.ceil((m.name.length * letter) / (slot - 8))));
      const under = (lines: number, word: boolean) =>
        size + 2 + lines * nameLine + (word ? 2 + tagLine : 0) + 8;
      out = y + under(Math.max(...row.map(linesOf)), true);
      row.forEach((m, i) => {
        spots.set(m.id, {
          member: m,
          x: cx + (i - (row.length - 1) / 2) * slot,
          y,
          size,
          width: slot,
          lead,
          out: y + under(linesOf(m), hasWord(m)),
        });
      });
      bottom = out;
      y = out + 14;
    }
    y = out + tierDrop;
  });
  return { width, height: bottom + 8, narrow, cx, you, lineTop, spots };
}

/** Work on its way down a line. Only drawn when motion is on. */
function Packet({ path }: { path: string }) {
  const style: CSSProperties = { offsetPath: `path("${path}")` };
  return <span className="team-packet" style={style} aria-hidden="true" />;
}

/**
 * The team as the org diagram on the landing page: you on top, a dotted line to the agent you
 * talk to, then sky curves fanning out from one point under each agent to the helpers it can
 * ask. All of it is printed on the page: no boxes. Nobody drags anything into place; the layout
 * follows the lines. Each octopus wears what it is doing right now (working, needs you, failed,
 * paused) with the same in a word under its name.
 *
 * Tap (or Enter) opens the agent. On a wide screen with a mouse, dragging from one agent onto
 * another lets the first ask the second: an accelerator, never the only way.
 *
 * `readOnly` (the office): no dragging, nothing to change; a tap only opens. An agent with two
 * or more runs at once prints how many by its octopus ("×3").
 */
export function TeamPicture({
  team,
  liveOf,
  focusId = null,
  joined = null,
  readOnly = false,
  onOpen,
  onConnect,
}: {
  team: Team;
  /** What each agent is doing right now, when the app knows. */
  liveOf?: LiveOf;
  /** The agent whose sheet is open: its lines stay lit. */
  focusId?: string | null;
  joined?: Joined | null;
  /** Look, don't touch: no drag to connect. */
  readOnly?: boolean;
  onOpen: (id: string) => void;
  onConnect?: (fromId: string, toId: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const motion = usePolvoMotion();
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

  const l = useMemo(
    () => placeTeam(team.tiers, width, (m) => memberNow(team, m, liveOf?.(m.id)).word !== null),
    [team, width, liveOf],
  );
  const { spots } = l;
  const lit = drag?.from ?? hover ?? focusId;

  const local = (e: ReactPointerEvent | PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const agentUnder = (e: PointerEvent): string | null => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    return el?.closest<HTMLElement>("[data-agent-id]")?.dataset.agentId ?? null;
  };

  function onPointerDown(e: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (readOnly || !onConnect || e.pointerType !== "mouse" || e.button !== 0) return;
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
      if (to && to !== s.id) onConnect?.(s.id, to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  /* lit and busy lines are drawn last, so they sit on top of the quiet ones */
  const lines = [...team.lines].sort((a, b) => {
    const rank = (line: (typeof team.lines)[number]) =>
      (line.inUse ? 2 : 0) + (lit && (line.fromAgentId === lit || line.toAgentId === lit) ? 1 : 0);
    return rank(a) - rank(b);
  });
  const curves = lines.flatMap((line) => {
    const a = spots.get(line.fromAgentId);
    const b = spots.get(line.toAgentId);
    return a && b ? [{ line, d: curve(a.x, a.out, b.x, b.y - 6) }] : [];
  });
  const roots = (team.tiers[0] ?? []).filter((m) => !m.helperOnly);
  const fromSpot = drag ? spots.get(drag.from) : undefined;

  return (
    <div
      className="team-picture"
      ref={box}
      style={{ height: l.height }}
      data-narrow={l.narrow || undefined}
      data-read-only={readOnly || undefined}
      data-dragging={drag ? "" : undefined}
    >
      <svg
        className="team-picture__lines"
        width={l.width}
        height={l.height}
        viewBox={`0 0 ${l.width} ${l.height}`}
        aria-hidden="true"
        focusable="false"
      >
        {roots.map((m) => {
          const s = spots.get(m.id)!;
          return (
            <path
              key={`owner-${m.id}`}
              className="team-line team-line--owner"
              d={
                s.lead
                  ? `M ${px(l.cx)} ${px(l.lineTop)} L ${px(l.cx)} ${px(s.y - 4)}`
                  : curve(l.cx, l.lineTop, s.x, s.y - 6)
              }
            />
          );
        })}
        {curves.map(({ line, d }) => {
          const on = lit !== null && (line.fromAgentId === lit || line.toAgentId === lit);
          const fresh = joined?.fromId === line.fromAgentId && joined.toId === line.toAgentId;
          return (
            <path
              key={line.id}
              className="team-line"
              data-lit={on || undefined}
              data-busy={line.inUse || undefined}
              data-fresh={fresh || undefined}
              d={d}
            />
          );
        })}
        {drag && fromSpot ? (
          <path
            className="team-line team-line--draft"
            d={`M ${px(fromSpot.x)} ${px(fromSpot.y + fromSpot.size / 2)} L ${px(drag.x)} ${px(drag.y)}`}
          />
        ) : null}
      </svg>

      <p className="team-you" style={{ left: l.cx }}>
        <span className="team-you__dot" style={{ width: l.you, height: l.you }}>
          <Icon icon={UserIcon} size={Math.round(l.you * 0.5)} />
        </span>
        <span className="team-you__word">You</span>
      </p>

      {[...spots.values()].map(({ member: m, x, y, size, width: w, lead }) => {
        const live = liveOf?.(m.id);
        const now = memberNow(team, m, live);
        const running = team.runsOf(m.id)?.running ?? 0;
        const happy =
          joined !== null && (joined.fromId === m.id || joined.toId === m.id) ? "happy" : undefined;
        return (
          <button
            key={m.id}
            type="button"
            className="team-member"
            style={{ left: x, top: y, width: w }}
            data-agent-id={m.id}
            data-lead={lead || undefined}
            data-state={now.state}
            data-selected={focusId === m.id || undefined}
            data-target={drag?.over === m.id || undefined}
            aria-label={`${m.name}. ${running >= 2 ? `${running} runs at once. ` : ""}${summary(team, m, live)}`}
            onPointerDown={readOnly ? undefined : (e) => onPointerDown(e, m.id)}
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
              size={size}
              state={now.state}
              mood={happy}
              animated={now.state !== "idle" && now.state !== "sleeping"}
            />
            {running >= 2 ? (
              // Printed by the octopus, in the label's mono: how many of it run at once.
              <span
                className="team-member__count"
                style={{ top: size * 0.12, left: `calc(50% + ${Math.round(size * 0.42)}px)` }}
                data-testid="run-count"
                aria-hidden="true"
              >
                ×{running}
              </span>
            ) : null}
            <span className="team-member__name">{m.name}</span>
            {now.word ? (
              // The avatar already wears the state's glyph: words alone under the name.
              <StatusPill tone={TAG_TONE[now.tone]} icon={null} className="team-member__tag">
                {now.word}
              </StatusPill>
            ) : null}
          </button>
        );
      })}

      {motion
        ? curves
            .filter(({ line }) => line.inUse)
            .map(({ line, d }) => <Packet key={`packet-${line.id}`} path={d} />)
        : null}
    </div>
  );
}
