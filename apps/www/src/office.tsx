/*
 * Overview as an office under the water: one water column where depth is rank. You stand above
 * the water, the lead swims in the shallows, the agents it asks are one band down and their
 * helpers one more. A folder is a cave in the reef; what the team can reach grows from the seabed
 * as kelp. Lime in the air is what waits on you; sky bubbles rise only from work in motion.
 *
 * Two layers in one box, as the team picture does it: an SVG backdrop that says nothing to a
 * screen reader, and HTML on top for everything that can be pressed. Under them one printed line
 * (the readout) says in words whatever is under the pointer, focused or pinned.
 *
 * It takes plain data (`OfficeView`), so the app's own office can feed it later.
 */
import { StatusPill, type PolvoExpression, type StatusTone } from "@polvo/ui";
import { useRef, useState, type KeyboardEvent } from "react";

import type { CastId } from "./cast";
import { OFFICE, OVERVIEW, type FolderId, type KelpId } from "./content";
import { curve } from "./diagrams";
import { useWidth } from "./hooks";
import { Icon } from "./icons";
import { Face } from "./mocks";
import {
  agentSentence,
  askSentence,
  folderSentence,
  kelpSentence,
  officeLayout,
  reachOf,
  reaches,
  workingIn,
  type OfficeLayout,
} from "./office-model";
import { officeTiers, type OfficeAgentView, type OfficeState, type OfficeView } from "./script";

/* ------------------------------------------------------------------ */
/* The picture                                                         */
/* ------------------------------------------------------------------ */

/** Each state as a face, and as words in the colour that has that job. */
const w = OFFICE.words;

const STATES: Record<
  OfficeState,
  { face: PolvoExpression; tone: StatusTone | null; words: string }
> = {
  idle: { face: "idle", tone: null, words: "" },
  working: { face: "working", tone: "working", words: w.working },
  needs: { face: "needs", tone: "needs", words: w.needs },
  done: { face: "done", tone: "done", words: w.done },
  failed: { face: "failed", tone: "failed", words: w.failed },
  paused: { face: "sleeping", tone: "quiet", words: w.paused },
};

/** What the pointer or the keyboard is on, or what was pinned with a press. */
type Mark =
  | { kind: "agent"; id: CastId }
  | { kind: "ask"; id: CastId }
  | { kind: "cave"; id: FolderId }
  | { kind: "kelp"; id: KelpId };

const same = (a: Mark | null, b: Mark | null) => a?.kind === b?.kind && a?.id === b?.id;

/** A waterline twice as wide as the pane, so it can drift by one pane and start over unseen. */
function wave(width: number, y: number): string {
  const half = 14;
  const count = Math.ceil((width * 2) / (half * 2)) + 1;
  return `M 0 ${y} q ${half / 2} -3 ${half} 0 ${`t ${half} 0 `.repeat(count * 2 - 1)}`;
}

/** One blade of kelp: a long leaf from the seabed, leaning a little. */
function blade(x: number, root: number, height: number, lean: number): string {
  const tip = root - height;
  return `M ${x - 4} ${root} Q ${x - 9 + lean} ${root - height / 2} ${x + lean} ${tip} Q ${x + 9 + lean} ${root - height / 2} ${x + 4} ${root} Z`;
}

/** Where a line leaves an agent (under it) and where it reaches the one it asks (above it). */
function linePath(layout: OfficeLayout, from: CastId, to: CastId): string {
  const a = layout.agents[from];
  const b = layout.agents[to];
  /* under an octopus with its words below, the line starts under the words */
  const start = a.label === "under" ? a.box.y + a.box.h + 2 : a.cy + a.size / 2 + 2;
  return curve(a.cx, start, b.cx, b.cy - b.size / 2 - 2);
}

function Backdrop({
  layout,
  view,
  hot,
  dimmed,
  pinned,
}: {
  layout: OfficeLayout;
  view: OfficeView;
  hot: Mark | null;
  dimmed: (kelp: KelpId) => boolean;
  pinned: Mark | null;
}) {
  const { width: W, height: H, waterline, seabed, you } = layout;
  const lead = layout.agents.polvo;
  return (
    <svg
      className="office__water"
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id="office-clip">
          <rect width={W} height={H} />
        </clipPath>
      </defs>
      <rect className="office__sea" y={waterline} width={W} height={H - waterline} />
      <g clipPath="url(#office-clip)">
        <path className="office__waterline" d={wave(W, waterline)} />
      </g>
      {layout.contours.map((y) => (
        <line key={y} className="office__contour" x1="0" x2={W} y1={y} y2={y} />
      ))}
      {OFFICE.kelp.map((kelp, k) => {
        const at = layout.kelp[kelp.id];
        const count = Math.max(3, Math.min(5, kelp.blades.length + 2));
        return (
          <g
            key={kelp.id}
            className={dimmed(kelp.id) ? "office__kelp is-dim" : "office__kelp"}
            style={{ transformOrigin: `${at.x}px ${seabed}px`, animationDelay: `${k * -1.3}s` }}
          >
            {Array.from({ length: count }, (_, i) => (
              <path
                key={i}
                d={blade(
                  at.x + (i - (count - 1) / 2) * 9,
                  seabed + 2,
                  at.height * (1 - (i % 3) * 0.16),
                  (i % 2 ? 5 : -4) + (i - 1),
                )}
              />
            ))}
          </g>
        );
      })}
      {OFFICE.folders.map((folder) => {
        const cave = layout.caves[folder.id];
        const mark: Mark = { kind: "cave", id: folder.id };
        const state = same(pinned, mark) ? " is-pinned" : same(hot, mark) ? " is-hot" : "";
        return (
          <rect
            key={folder.id}
            className={`office__cave${state}`}
            x={cave.x}
            y={cave.y}
            width={cave.w}
            height={cave.h}
            rx="24"
          />
        );
      })}
      <rect className="office__bed" y={seabed} width={W} height={H - seabed} />
      {/* sand: rows of dots, each row a dashed line (no pattern fill) */}
      {Array.from({ length: Math.floor((H - seabed - 6) / 10) }, (_, row) => (
        <line
          key={row}
          className="office__sand"
          x1={row % 2 ? 6 : 1}
          x2={W}
          y1={seabed + 8 + row * 10}
          y2={seabed + 8 + row * 10}
        />
      ))}
      <line className="office__bedline" x1="0" x2={W} y1={seabed} y2={seabed} />
      {/* you to the lead: the one dotted line */}
      <path
        className="office__you-line"
        d={curve(you.cx, you.cy + you.size / 2 + 2, lead.cx, lead.cy - lead.size / 2 - 2)}
      />
      {view.lines.map((line) => {
        const lit = hot?.kind === "agent" && (hot.id === line.from || hot.id === line.to);
        return (
          <path
            key={`${line.from}>${line.to}`}
            className={`office__line${line.inUse ? " is-used" : ""}${lit ? " is-hot" : ""}`}
            d={linePath(layout, line.from, line.to)}
          />
        );
      })}
      {/* what an agent waits for: a dotted lime tether up to its chip in the air */}
      {view.asks.slice(0, 1).map((ask) => {
        const a = layout.agents[ask.who];
        const x = layout.wide ? layout.chips.x + 14 : a.cx + a.size / 2 + 6;
        return (
          <path
            key={ask.who}
            className="office__tether"
            d={`M ${a.cx + a.size / 2 - 6} ${a.cy - a.size / 2 + 8} L ${x} ${waterline - 4}`}
          />
        );
      })}
      {/* work in motion: bubbles rise from whoever works */}
      {view.agents
        .filter((agent) => agent.state === "working")
        .map((agent) => {
          const a = layout.agents[agent.who];
          const x = a.cx + a.size / 2 - 2;
          const y = a.cy - a.size / 2 + 2;
          return (
            <g key={agent.who} className="office__bubbles">
              <circle cx={x} cy={y} r="3" />
              <circle cx={x + 7} cy={y - 11} r="2" />
              <circle cx={x - 2} cy={y - 21} r="2.5" />
            </g>
          );
        })}
    </svg>
  );
}

function AgentLabel({
  agent,
  asker,
  wide,
}: {
  agent: OfficeAgentView;
  /** The name of who it works for right now, if anyone. */
  asker: string | undefined;
  wide: boolean;
}) {
  const state = STATES[agent.state];
  return (
    <span className="office__label">
      <span className="office__name">
        <b>{agent.name}</b>
        {wide ? <span className="office__role">{agent.role}</span> : null}
      </span>
      {state.tone ? (
        <StatusPill tone={state.tone} icon={agent.state === "working" ? undefined : null}>
          {state.words}
        </StatusPill>
      ) : null}
      {wide && agent.state !== "failed" && agent.state !== "paused" ? (
        <span className="office__doing">
          {asker ? `${w.forLine} ${asker}: ${agent.line}` : agent.line}
        </span>
      ) : null}
    </span>
  );
}

/** What each part of the picture needs: where things are, what the job is doing, and the marks. */
interface Scene {
  layout: OfficeLayout;
  view: OfficeView;
  /** What the pointer or the keyboard is on, else what is pinned. */
  on: Mark | null;
  pinned: Mark | null;
  pin: (mark: Mark) => void;
  /** What every pressable thing shares: its sentence, the roving tab stop, the mark. */
  item: (mark: Mark, label: string) => Record<string, unknown>;
  nameOf: (who: CastId) => string;
  onOpen: (who: CastId) => void;
}

/** Above the water: you, and exactly what waits on you. */
function Air({ scene, onList }: { scene: Scene; onList?: () => void }) {
  const { layout, view, item, nameOf, onOpen } = scene;
  const { you } = layout;
  const shown = view.asks.slice(0, 2);
  const more = view.asks.length - shown.length;
  return (
    <>
      <span
        className="you-dot office__you"
        style={{
          left: you.cx - you.size / 2,
          top: you.cy - you.size / 2,
          width: you.size,
          height: you.size,
        }}
        aria-hidden="true"
      >
        <Icon name="you" size={16} />
      </span>
      <span
        className="office__you-word"
        style={{ left: you.cx + you.size / 2 + 6, top: you.cy - 9 }}
        aria-hidden="true"
      >
        {OFFICE.you}
      </span>
      <div className="office__air" style={{ left: layout.chips.x, top: layout.chips.y }}>
        {shown.length === 0 ? <p className="office__calm">{OVERVIEW.nothing}</p> : null}
        {shown.map((ask) => (
          <button
            key={ask.who}
            type="button"
            className="office__chip"
            {...item({ kind: "ask", id: ask.who }, askSentence(ask, view))}
            onClick={() => onOpen(ask.who)}
          >
            <Icon name="hand" size={14} />
            <span>{layout.wide ? `${nameOf(ask.who)} · ${ask.action}` : ask.action}</span>
          </button>
        ))}
        {more > 0 ? (
          <button
            type="button"
            className="office__chip"
            data-item="ask:more"
            aria-label={`${more} ${w.more}`}
            tabIndex={-1}
            onClick={onList}
          >
            +{more}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** The team, top down and left to right: the order the arrow keys walk. */
function Team({ scene }: { scene: Scene }) {
  const { layout, view, on, item, nameOf, onOpen } = scene;
  const tiers = officeTiers(view.lines);
  const ordered = [...view.agents].sort(
    (a, b) =>
      (tiers.get(a.who) ?? 1) - (tiers.get(b.who) ?? 1) ||
      layout.agents[a.who].cx - layout.agents[b.who].cx,
  );
  return (
    <>
      {ordered.map((agent) => {
        const at = layout.agents[agent.who];
        const dim = on?.kind === "kelp" && !reaches(on.id, agent.who);
        return (
          <button
            key={agent.who}
            type="button"
            className={`office__agent office__agent--${at.label}${dim ? " is-dim" : ""}`}
            data-agent={agent.who}
            data-state={agent.state}
            style={{ left: at.box.x, top: at.box.y, width: at.box.w }}
            {...item({ kind: "agent", id: agent.who }, `${agentSentence(agent, view)} ${w.open}`)}
            onClick={() => onOpen(agent.who)}
          >
            <Face who={agent.who} size={at.size} expression={STATES[agent.state].face} />
            <AgentLabel
              agent={agent}
              asker={agent.forWhom ? nameOf(agent.forWhom) : undefined}
              wide={layout.wide}
            />
          </button>
        );
      })}
    </>
  );
}

/** Folder tabs on the caves, then the stands of kelp by name. A press pins one. */
function Ground({ scene }: { scene: Scene }) {
  const { layout, view, on, pinned, pin, item } = scene;
  return (
    <>
      {OFFICE.folders.map((folder) => {
        const cave = layout.caves[folder.id];
        const mark: Mark = { kind: "cave", id: folder.id };
        const busy = workingIn(folder.id, view).length;
        return (
          <button
            key={folder.id}
            type="button"
            className="office__tab"
            data-folder={folder.id}
            aria-pressed={same(pinned, mark)}
            style={{
              right: layout.width - cave.x - cave.w + (layout.wide ? 14 : 8),
              top: cave.y - 22,
              maxWidth: cave.w - (layout.wide ? 28 : 16),
            }}
            {...item(mark, folderSentence(folder.id, view))}
            onClick={() => pin(mark)}
          >
            {layout.wide ? <Icon name="folder" size={13} /> : null}
            <span className="office__tab-name">{folder.name}</span>
            {busy > 1 && layout.wide ? (
              <span className="office__tab-busy">
                · {busy} {w.atWork}
              </span>
            ) : null}
          </button>
        );
      })}
      <div className="office__stands">
        {OFFICE.kelp.map((kelp) => {
          const mark: Mark = { kind: "kelp", id: kelp.id };
          const reach = reachOf(kelp.id);
          const dim = on?.kind === "agent" && !reaches(kelp.id, on.id);
          return (
            <button
              key={kelp.id}
              type="button"
              className={`office__stand${dim ? " is-dim" : ""}`}
              data-kelp={kelp.id}
              aria-pressed={same(pinned, mark)}
              style={layout.wide ? { left: layout.kelp[kelp.id].x } : undefined}
              {...item(mark, kelpSentence(kelp.id, view))}
              onClick={() => pin(mark)}
            >
              <span className="office__stand-name">
                <Icon name={kelp.icon} size={13} />
                {layout.wide ? kelp.name : kelp.short} {reach.length}
              </span>
              {layout.wide ? (
                <span className="office__reach">
                  {reach.map((who) => (
                    <Face key={who} who={who} size={20} />
                  ))}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** Whatever is marked, as one sentence; with nothing marked, who answers to whom. */
function readoutOf(on: Mark | null, view: OfficeView): string {
  if (!on) return w.hierarchy;
  if (on.kind === "agent")
    return agentSentence(
      view.agents.find((a) => a.who === on.id)!,
      view,
    );
  if (on.kind === "cave") return folderSentence(on.id, view);
  if (on.kind === "kelp") return kelpSentence(on.id, view);
  const ask = view.asks.find((a) => a.who === on.id);
  return ask ? askSentence(ask, view) : w.hierarchy;
}

const KEYS: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  Home: -Infinity,
  End: Infinity,
};

export function OfficeScene({
  view,
  paused = false,
  onOpen,
  onList,
}: {
  view: OfficeView;
  /** Off screen: everything that moves holds still. */
  paused?: boolean;
  onOpen: (who: CastId) => void;
  /** More waits on you than the air has room for: open the list. */
  onList?: () => void;
}) {
  const [boxRef, width] = useWidth<HTMLDivElement>(678);
  const layout = officeLayout(width);
  const box = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<Mark | null>(null);
  const [pinned, setPinned] = useState<Mark | null>(null);
  /* one tab stop: the item the arrow keys were last on, else the first in reading order */
  const [stop, setStop] = useState<string | null>(null);
  const first = view.asks.length ? `ask:${view.asks[0]!.who}` : "agent:polvo";
  const on = hot ?? pinned;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") return setPinned(null);
    const step = KEYS[event.key];
    if (step === undefined) return;
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, at + step))]?.focus();
  };

  const scene: Scene = {
    layout,
    view,
    on,
    pinned,
    pin: (mark) => setPinned((now) => (same(now, mark) ? null : mark)),
    item: (mark, label) => {
      const key = `${mark.kind}:${mark.id}`;
      return {
        "data-item": key,
        "aria-label": label,
        tabIndex: (stop ?? first) === key ? 0 : -1,
        onPointerEnter: () => setHot(mark),
        onPointerLeave: () => setHot(null),
        onFocus: () => {
          setHot(mark);
          setStop(key);
        },
        onBlur: () => setHot(null),
      };
    },
    nameOf: (who) => view.agents.find((a) => a.who === who)?.name ?? who,
    onOpen,
  };

  return (
    <div
      className={layout.wide ? "office" : "office office--compact"}
      data-paused={paused ? "" : undefined}
      data-testid="demo-office"
    >
      <div ref={boxRef} className="office__measure">
        <div
          ref={box}
          className="office__scene"
          role="group"
          aria-label={OFFICE.label}
          style={{ width: layout.width, height: layout.height }}
          onKeyDown={onKeyDown}
        >
          <p className="polvo-sr-only">{w.hierarchy}</p>
          <Backdrop
            layout={layout}
            view={view}
            hot={hot}
            dimmed={(kelp) => on?.kind === "agent" && !reaches(kelp, on.id)}
            pinned={pinned}
          />
          {/* work handed down a line, or a result coming back up it: once per change */}
          <div className="office__packets" aria-hidden="true">
            {view.lines
              .filter((line) => line.packet !== "none")
              .map((line) => (
                <span
                  key={`${line.from}>${line.to}:${line.packet}`}
                  className={line.packet === "up" ? "packet packet--up" : "packet"}
                  style={{ offsetPath: `path("${linePath(layout, line.from, line.to)}")` }}
                />
              ))}
          </div>
          <Air scene={scene} onList={onList} />
          <Team scene={scene} />
          <Ground scene={scene} />
        </div>
      </div>
      <div className="office__foot">
        <p className="office__readout" aria-live="polite">
          {readoutOf(on, view)}
        </p>
      </div>
    </div>
  );
}
