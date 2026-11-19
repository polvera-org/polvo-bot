/*
 * Overview as an office on a reef: rocks seen from three quarters, where height is rank. You are
 * in the boat on the water, the lead sits on the highest rock, the agents it asks stand one level
 * down and their helper one step under them. A folder is a room on a rock, with a folder's tab
 * on its back wall. What waits on you surfaces beside your boat as a lime buoy, tied to whoever
 * asks. A working octopus wears the last step of its run, like the tail of a log.
 *
 * Flat: every surface is one fill, a rock is three tones (top, left, right), and depth is overlap
 * and three layers that shift a little with the pointer. The octopuses are the kit's character,
 * in the engine's own states.
 *
 * An SVG per layer says nothing to a screen reader; everything that can be pressed is HTML on
 * top. Under the picture one printed line (the readout) says in words whatever is under the
 * pointer, focused or pinned.
 *
 * It takes plain data (`OfficeView`), so the app's own office can feed it later.
 */
import { usePolvoMotion, type PolvoExpression } from "@polvo/ui";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import type { CastId } from "./cast";
import { OFFICE, OVERVIEW, type FolderId } from "./content";
import { useBox, useWidth } from "./hooks";
import { Icon } from "./icons";
import { Face } from "./mocks";
import { BackArt, FarArt, FrontArt, NearArt } from "./office-art";
import {
  OFFICE_FOOT,
  agentSentence,
  askSentence,
  folderSentence,
  officeLayout,
  stepSpot,
  type OfficeLayout,
} from "./office-model";
import { officeTiers, type OfficeAgentView, type OfficeState, type OfficeView } from "./script";

const w = OFFICE.words;

/** Each state is the engine's own expression: face, pose and glyph. */
const FACES: Record<OfficeState, PolvoExpression> = {
  idle: "idle",
  working: "working",
  needs: "needs",
  done: "done",
  failed: "failed",
  paused: "sleeping",
};

/** What the pointer or the keyboard is on, or what was pinned with a press. */
type Mark =
  { kind: "agent"; id: CastId } | { kind: "ask"; id: CastId } | { kind: "cave"; id: FolderId };

const same = (a: Mark | null, b: Mark | null) => a?.kind === b?.kind && a?.id === b?.id;

/* ------------------------------------------------------------------ */
/* The picture                                                         */
/* ------------------------------------------------------------------ */

/** What each part of the picture needs: where things are, what the job is doing, and the marks. */
interface Scene {
  layout: OfficeLayout;
  view: OfficeView;
  /** What the pointer or the keyboard is on, else what is pinned. */
  on: Mark | null;
  pinned: Mark | null;
  pin: (mark: Mark) => void;
  /** What every pressable thing shares: its sentence, its place in the arrow-key order, the mark. */
  item: (mark: Mark, label: string) => Record<string, unknown>;
  /** The steps of a working agent's run that have happened by now, oldest first. */
  tail: (agent: OfficeAgentView) => readonly string[];
  onOpen: (who: CastId) => void;
}

/** An octopus on its floor. A press opens its chat. While it works it wears its last step. */
function Agent({ agent, scene }: { agent: OfficeAgentView; scene: Scene }) {
  const { layout, view, on, item, tail, onOpen } = scene;
  const at = layout.agents[agent.who];
  const steps = tail(agent);
  const hot = on?.kind === "agent" && on.id === agent.who;
  const dim = on?.kind === "cave" && agent.folder !== on.id;
  /* in the compact picture only the lead and the one you are on wear their step */
  const worn = steps.length > 0 && (layout.wide || hot || agent.who === "polvo");
  const last = steps.at(-1);
  /* kept off the folders' tabs and inside the picture: placed by the model, cut by its width */
  const spot = worn ? stepSpot(agent.who, layout) : null;
  return (
    <button
      type="button"
      className={`office__agent${dim ? " is-dim" : ""}`}
      data-agent={agent.who}
      data-state={agent.state}
      style={{ left: at.box.x, top: at.box.y, width: at.box.w, height: at.box.h }}
      {...item(
        { kind: "agent", id: agent.who },
        `${agentSentence(agent, view)}${last ? ` ${OFFICE.lastStep} ${last}.` : ""} ${w.open}`,
      )}
      onClick={() => onOpen(agent.who)}
    >
      {spot ? (
        <span
          className={hot ? "office__step is-open" : "office__step"}
          data-align={spot.align}
          style={{
            left: spot.x - at.box.x,
            bottom: at.box.y + at.box.h - spot.bottom,
            maxWidth: spot.max,
          }}
          aria-live="off"
        >
          {(hot ? steps.slice(-4) : steps.slice(-1)).map((step) => (
            <span key={step}>{step}</span>
          ))}
        </span>
      ) : null}
      <Face who={agent.who} size={at.size} expression={FACES[agent.state]} />
    </button>
  );
}

/** What waits on you, surfacing beside your boat: a lime buoy that says what it is. */
function Buoy({ ask, scene }: { ask: OfficeView["asks"][number]; scene: Scene }) {
  const { layout, view, item, onOpen } = scene;
  const size = Math.round(26 * layout.unit + 4);
  return (
    <button
      type="button"
      className="office__buoy"
      style={{ left: layout.buoys[ask.who] - size / 2, top: layout.waterline - size / 2 }}
      {...item({ kind: "ask", id: ask.who }, askSentence(ask, view))}
      onClick={() => onOpen(ask.who)}
    >
      <span className="office__float" style={{ width: size, height: size }}>
        <Icon name="hand" size={Math.round(size * 0.55)} />
      </span>
      <span className="office__ask">{ask.action}</span>
    </button>
  );
}

/** A folder's room, as something to press: it pins the room and says who is in it. */
function Room({ id, scene }: { id: FolderId; scene: Scene }) {
  const { layout, view, pinned, pin, item } = scene;
  const tile = layout.tiles[id];
  const mark: Mark = { kind: "cave", id };
  const top = tile.c[1] - tile.r[1] - layout.wall - 24 * layout.unit;
  return (
    <button
      type="button"
      className="office__room-press"
      data-folder={id}
      aria-pressed={same(pinned, mark)}
      style={{
        left: tile.c[0] - tile.r[0],
        top,
        width: tile.r[0] * 2,
        height: tile.c[1] + tile.r[1] * 0.4 - top,
      }}
      {...item(mark, folderSentence(id, view))}
      onClick={() => pin(mark)}
    />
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

/** How often a working agent's run takes its next step, in the picture. */
const STEP_MS = 2300;

/** The runs go on: one more step every couple of seconds, while the picture is watched. */
function useTail(view: OfficeView, live: boolean, motion: boolean) {
  const [tick, setTick] = useState(0);
  const running = live && view.agents.some((agent) => agent.steps.length > 0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick((now) => now + 1), STEP_MS);
    return () => window.clearInterval(timer);
  }, [running]);
  /* when each agent's present run began, in ticks: a new task starts its tail over */
  const began = useRef(new Map<CastId, { run: readonly string[]; at: number }>());
  return (agent: OfficeAgentView): readonly string[] => {
    if (agent.steps.length === 0) return [];
    /* with motion off the picture is still: the whole tail, its last step showing */
    if (!motion) return agent.steps;
    let run = began.current.get(agent.who);
    if (run?.run !== agent.steps) {
      run = { run: agent.steps, at: tick };
      began.current.set(agent.who, run);
    }
    return agent.steps.slice(0, Math.min(agent.steps.length, tick - run.at + 1));
  };
}

/** The team top down, each tier left to right. */
function inOrder(view: OfficeView, layout: OfficeLayout): OfficeAgentView[] {
  const tiers = officeTiers(view.lines);
  return [...view.agents].sort(
    (a, b) =>
      (tiers.get(a.who) ?? 1) - (tiers.get(b.who) ?? 1) ||
      layout.agents[a.who].x - layout.agents[b.who].x,
  );
}

/** You, in the boat. */
function You({ layout }: { layout: OfficeLayout }) {
  const { cx, cy, size } = layout.you;
  return (
    <span
      className="you-dot office__you"
      style={{ left: cx - size / 2, top: cy - size / 2, width: size, height: size }}
      aria-hidden="true"
    >
      <Icon name="you" size={Math.round(size * 0.5)} />
    </span>
  );
}

/** The three layers, far to near, with everything that can be pressed on top of its own. */
function Layers({ scene, hot }: { scene: Scene; hot: Mark | null }) {
  const { layout, view, pinned } = scene;
  const lead = view.agents.find((agent) => agent.who === "polvo")!;
  const leadAsk = view.asks.find((ask) => ask.who === "polvo");
  const roomClass = (id: FolderId) => {
    const mark: Mark = { kind: "cave", id };
    const asleep = view.agents.filter((a) => a.folder === id).every((a) => a.state === "paused");
    const lit = same(pinned, mark) ? " is-pinned" : same(hot, mark) ? " is-hot" : "";
    return `office__room${asleep ? " is-off" : ""}${lit}`;
  };
  return (
    <>
      <div className="office__layer" data-depth="far">
        <FarArt layout={layout} />
      </div>
      <div className="office__layer" data-depth="back">
        <BackArt layout={layout} view={view} />
        <You layout={layout} />
        <Agent agent={lead} scene={scene} />
        {leadAsk ? <Buoy ask={leadAsk} scene={scene} /> : null}
      </div>
      <div className="office__layer" data-depth="near">
        <NearArt layout={layout} view={view} roomClass={roomClass} />
        {OFFICE.folders.map((folder) => (
          <Room key={folder.id} id={folder.id} scene={scene} />
        ))}
        {inOrder(view, layout)
          .filter((agent) => agent !== lead)
          .map((agent) => (
            <Agent key={agent.who} agent={agent} scene={scene} />
          ))}
        <FrontArt layout={layout} view={view} />
        {view.asks
          .filter((ask) => ask !== leadAsk)
          .map((ask) => (
            <Buoy key={ask.who} ask={ask} scene={scene} />
          ))}
      </div>
    </>
  );
}

export function OfficeScene({
  view,
  paused = false,
  onOpen,
}: {
  view: OfficeView;
  /** Off screen: everything that moves holds still. */
  paused?: boolean;
  onOpen: (who: CastId) => void;
}) {
  /* the pane's size is set from outside; the picture is fitted to it, so it cannot change it */
  const [paneRef, pane] = useBox<HTMLDivElement>();
  const [boxRef, width] = useWidth<HTMLDivElement>(678);
  const layout = officeLayout(width, pane ?? undefined);
  const motion = usePolvoMotion();
  const box = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<Mark | null>(null);
  const [pinned, setPinned] = useState<Mark | null>(null);
  /* one tab stop: the item the arrow keys were last on, else the first in reading order */
  const [stop, setStop] = useState<string | null>(null);
  const on = hot ?? pinned;
  const tail = useTail(view, motion && !paused, motion);

  /* reading order, whatever layer a thing is drawn in: what waits, the team top down, the rooms */
  const order = [
    ...view.asks.map((ask) => `ask:${ask.who}`),
    ...inOrder(view, layout).map((agent) => `agent:${agent.who}`),
    ...OFFICE.folders.map((folder) => `cave:${folder.id}`),
  ];
  const first = order[0]!;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") return setPinned(null);
    const step = KEYS[event.key];
    if (step === undefined) return;
    const at = order.indexOf((document.activeElement as HTMLElement | null)?.dataset.item ?? "");
    if (at < 0) return;
    event.preventDefault();
    const next = order[Math.max(0, Math.min(order.length - 1, at + step))]!;
    box.current?.querySelector<HTMLElement>(`[data-item="${next}"]`)?.focus();
  };

  /* the camera: each layer shifts a little with the pointer, the near ones more. Not for a
     finger, and not with motion off. */
  const look = (x: number, y: number) => {
    box.current?.style.setProperty("--look-x", x.toFixed(3));
    box.current?.style.setProperty("--look-y", y.toFixed(3));
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!motion || paused || event.pointerType === "touch") return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    look(
      ((event.clientX - rect.left) / rect.width - 0.5) * 2,
      ((event.clientY - rect.top) / rect.height - 0.5) * 2,
    );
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
    tail,
    onOpen,
  };

  return (
    <div
      ref={paneRef}
      className={layout.wide ? "office" : "office office--compact"}
      data-paused={paused ? "" : undefined}
      data-testid="demo-office"
      style={
        { "--office-foot": `${OFFICE_FOOT[layout.wide ? "wide" : "compact"]}px` } as CSSProperties
      }
    >
      {/* the picture's window: the wide picture is fitted to it and clipped; only the compact
          one scrolls, in a gutter that is kept whether or not the scrollbar shows */}
      <div
        className={layout.wide ? "office__view" : "office__view polvo-scroll"}
        data-testid="office-view"
      >
        <div ref={boxRef} className="office__measure">
          <div
            ref={box}
            className="office__scene"
            role="group"
            aria-label={OFFICE.label}
            style={{ width: layout.width, height: layout.height }}
            onKeyDown={onKeyDown}
            onPointerMove={onPointerMove}
            onPointerLeave={() => look(0, 0)}
          >
            <p className="polvo-sr-only">{w.hierarchy}</p>
            <Layers scene={scene} hot={hot} />
            {view.asks.length === 0 ? <p className="office__calm">{OVERVIEW.nothing}</p> : null}
          </div>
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
