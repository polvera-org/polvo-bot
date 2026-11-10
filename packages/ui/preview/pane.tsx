import { StrictMode, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "./preview.css";
import { AgentAvatar, ListGroup, ListRow, ScrollArea, agentAvatarTraits } from "../src/index.js";
// moods are new; read them from the component until the package index re-exports them
import {
  AGENT_AVATAR_MOODS,
  type AgentAvatarMood,
  type AgentAvatarState,
} from "../src/components/AgentAvatar/index.js";
import { BUBBLES, CHATS, NAMES, PANE_HEIGHT_MESSAGE, readPaneOptions } from "./data.js";

const options = readPaneOptions(window.location.search);
const { theme, animated, working } = options;
const backdrop = theme === "dark" ? options.backdrop : "theme";

// the real theme selectors in tokens.css decide every colour from here on
document.documentElement.dataset.theme = theme;
document.documentElement.dataset.backdrop = backdrop;

const WALL_SIZES = [24, 32, 40, 48, 128] as const;
const STRIP_SIZES = [24, 32, 48] as const;
const STRIP_SEEDS = ["Planner", "Builder", "Scout"] as const;
const STATE_COLUMNS: readonly AgentAvatarState[] = ["working", "waiting", "error"];
const BACKDROPS =
  theme === "dark" ? (["theme", "night", "neutral"] as const) : (["theme", "paper"] as const);
const BACKDROP_LABEL: Record<string, string> = {
  theme: "theme page",
  night: "night blue",
  neutral: "near-black grey",
  paper: "paper 2",
};

/** One seed per palette entry, so every body colour shows up in the palette strip. */
const PALETTE_SEEDS = Array.from({ length: 8 }, (_, i) => {
  const n = i + 1;
  return (
    NAMES.find((name) => agentAvatarTraits(name).palette === n) ??
    Array.from({ length: 400 }, (_, k) => `palette-${k}`).find(
      (s) => agentAvatarTraits(s).palette === n,
    )!
  );
});

const MOOD_LABEL: Record<AgentAvatarMood, string> = {
  neutral: "neutral · round, flat",
  calm: "calm · round, smile",
  happy: "happy · arcs, grin",
  sleepy: "sleepy · half-lids, flat",
  surprised: "surprised · round, o",
  playful: "playful · wink, smile",
};

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="wall-block">
      <h3>{title}</h3>
      {note && <p className="note">{note}</p>}
      {children}
    </section>
  );
}

function ChatList({ size }: { size: 40 | 48 }) {
  return (
    <ListGroup title={`Chat list · ${size}px`} headingLevel={3} sticky={false}>
      {CHATS.map((c) => (
        <ListRow
          key={c.name}
          leading={<AgentAvatar seed={c.name} size={size} animated={animated} state={c.state} />}
          title={c.name}
          subtitle={c.state === "idle" ? c.line : `${c.state} · ${c.line}`}
          trailing={<span className="chat-time">{c.time}</span>}
        />
      ))}
    </ListGroup>
  );
}

function Bubbles({ size }: { size: 24 | 32 }) {
  return (
    <div className="bubbles">
      <h4>{size}px</h4>
      {BUBBLES.map((b) => (
        <div key={b.name} className="bubble-row">
          <AgentAvatar seed={b.name} size={size} animated={animated} state={b.state} />
          <div className="bubble">
            <span className="bubble-name">{b.name}</span>
            {b.text}
          </div>
        </div>
      ))}
    </div>
  );
}

function ExpressionStrip() {
  return (
    <ScrollArea className="strip-scroll">
      <table className="strip">
        <thead>
          <tr>
            <th />
            {AGENT_AVATAR_MOODS.map((m) => (
              <th key={m} scope="col">
                {MOOD_LABEL[m]}
              </th>
            ))}
            {STATE_COLUMNS.map((s) => (
              <th key={s} scope="col">
                state: {s}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {STRIP_SEEDS.flatMap((seed) =>
            STRIP_SIZES.map((size) => (
              <tr key={`${seed}-${size}`}>
                <th scope="row">
                  {seed} · {size}px
                </th>
                {AGENT_AVATAR_MOODS.map((mood) => (
                  <td key={mood}>
                    <AgentAvatar seed={seed} size={size} mood={mood} title={`${seed} · ${mood}`} />
                  </td>
                ))}
                {STATE_COLUMNS.map((state) => (
                  <td key={state}>
                    <AgentAvatar
                      seed={seed}
                      size={size}
                      state={state}
                      animated={animated}
                      title={`${seed} · ${state}`}
                    />
                  </td>
                ))}
              </tr>
            )),
          )}
        </tbody>
      </table>
    </ScrollArea>
  );
}

function Pane() {
  useEffect(() => {
    const report = () =>
      window.parent.postMessage(
        {
          type: PANE_HEIGHT_MESSAGE,
          theme,
          height: Math.ceil(document.documentElement.scrollHeight),
        },
        window.location.origin,
      );
    const observer = new ResizeObserver(report);
    observer.observe(document.body);
    report();
    return () => observer.disconnect();
  }, []);

  return (
    <div className="pane">
      <h2>{theme}</h2>

      <Section title="Where it lives: the chat list">
        <div className="chat-lists">
          <ChatList size={48} />
          <ChatList size={40} />
        </div>
      </Section>

      <Section title="Message bubbles">
        <div className="bubble-sizes">
          <Bubbles size={24} />
          <Bubbles size={32} />
        </div>
      </Section>

      <Section
        title="Every expression and state"
        note="Columns 1–6 are the resting faces (as moods), 7–9 the states. Each state also changes the pose: working bobs, waiting raises a hand, error leans."
      >
        <ExpressionStrip />
      </Section>

      {WALL_SIZES.map((size) => (
        <Section key={size} title={`${size}px · 60 seeds`}>
          <div className="wall" style={{ gap: Math.max(6, size / 5) }}>
            {NAMES.map((name, i) => (
              <AgentAvatar
                key={name}
                seed={name}
                name={name}
                title={name}
                size={size}
                animated={animated}
                state={working && i % 7 === 0 ? "working" : "idle"}
              />
            ))}
          </div>
        </Section>
      ))}

      <Section title="The 8 palettes on each page tone, 32px">
        {BACKDROPS.map((b) => (
          <div key={b} className="backdrop-strip" data-strip={b}>
            <span className="backdrop-label">{BACKDROP_LABEL[b]}</span>
            {PALETTE_SEEDS.map((seed) => (
              <AgentAvatar key={seed} seed={seed} size={32} title={seed} />
            ))}
          </div>
        ))}
      </Section>

      <Section title="named sizes: xs 20 · sm 24 · md 32 · lg 40 · xl 96 · 2xl 128">
        <div className="wall wall--baseline">
          {(["xs", "sm", "md", "lg", "xl", "2xl"] as const).map((s) => (
            <AgentAvatar key={s} seed="Planner" size={s} animated={animated} />
          ))}
        </div>
      </Section>

      <Section title="the first 30, with their traits">
        <ul className="list">
          {NAMES.slice(0, 30).map((name) => {
            const t = agentAvatarTraits(name);
            return (
              <li key={name}>
                <AgentAvatar seed={name} size="md" animated={animated} />
                <span className="list-name">{name}</span>
                <span className="list-traits">
                  {t.palette} · {t.body} · {t.eyes} · {t.mouth} · {t.arms} · {t.marking}
                </span>
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Pane />
  </StrictMode>,
);
