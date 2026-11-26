// Seed playground: `pnpm --filter @polvo/ui preview:avatars` → http://localhost:4405/seeds.html
// Type a seed, shuffle a wall of them, and watch one up close with a life of its own.
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "./preview.css";
import {
  AGENT_AVATAR_STATES,
  AgentAvatar,
  Button,
  Input,
  POLVO_HEADS,
  PolvoCharacter,
  SegmentedControl,
  Select,
  Switch,
  agentAvatarExpression,
  agentAvatarSpec,
  type AgentAvatarState,
  type PolvoHead,
  type PolvoSpec,
} from "../src/index.js";

const WORDS = [
  "Atlas", "Bia", "Coda", "Dot", "Echo", "Fig", "Gus", "Hana", "Iris", "Jojo", "Kiko", "Lumen",
  "Mabel", "Nico", "Olive", "Pip", "Quinn", "Rumi", "Sol", "Tito", "Uma", "Vera", "Wim", "Yara",
  "Zeca", "Mochi", "Biscuit", "Pebble", "Taco", "Nimbus", "Sprout", "Bolt",
];
const randomSeed = () =>
  `${WORDS[Math.floor(Math.random() * WORDS.length)]}-${Math.floor(Math.random() * 1000)}`;
const wall = () => Array.from({ length: 36 }, randomSeed);

/* The saved avatar seeds of the bundled team: the same strings the app stores, so a preset here
   is drawn exactly as it is in the app (hero and row alike). */
const TEAM_SEEDS = [
  "polvo",
  "scout-researcher",
  "pixel-page-maker",
  "quill-writer",
  "juno-planner",
  "noor-clarifier",
  "sweep-operator",
  "bram-builder",
  "wren-reviewer",
];

const HEAD_OPTIONS = [
  { value: "seed", label: "Shape: from seed" },
  ...(Object.keys(POLVO_HEADS) as PolvoHead[]).map((h) => ({ value: h, label: `Shape: ${h}` })),
];

function describe(spec: PolvoSpec): string {
  const eyes = spec.eyeTall > 0 ? `pill eyes ${spec.eyeTall.toFixed(2)}` : "dot eyes";
  return [
    spec.color,
    spec.head,
    eyes,
    `size ${spec.eyeK.toFixed(2)}`,
    `mouth ${spec.idleMouth}`,
    `face x ${spec.faceX.toFixed(2)}`,
    `gaze ${spec.gazeX.toFixed(2)}, ${spec.gazeY.toFixed(2)}`,
    `tilt ${spec.tiltK.toFixed(1)}°`,
    spec.tone !== "none" ? `two-tone ${spec.tone}` : "one colour",
    spec.quirks.length ? `quirks ${spec.quirks.join(", ")}` : "no quirks",
    `accessory ${spec.accessory}`,
  ].join(" · ");
}

function App() {
  const [theme, setTheme] = useState("dark");
  const [seed, setSeed] = useState("Mochi-7");
  const [seeds, setSeeds] = useState(wall);
  const [state, setState] = useState<AgentAvatarState>("idle");
  const [size, setSize] = useState("48");
  const [head, setHead] = useState("seed");
  const [accessories, setAccessories] = useState(false);
  const [animated, setAnimated] = useState(true);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const look = useMemo(() => {
    const l: Partial<PolvoSpec> = {};
    if (head !== "seed") l.head = head as PolvoHead;
    if (!accessories) l.accessory = "none";
    return l;
  }, [head, accessories]);
  const spec = agentAvatarSpec(seed, look);
  const px = Number(size);

  return (
    <main className="seeds">
      <header className="bar">
        <h1>Avatar seeds</h1>
        <SegmentedControl
          aria-label="Theme"
          size="sm"
          value={theme}
          onValueChange={setTheme}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
        <Switch label="Animated" checked={animated} onCheckedChange={setAnimated} />
        <Switch label="Accessories" checked={accessories} onCheckedChange={setAccessories} />
        <div className="seeds-select">
          <Select options={HEAD_OPTIONS} value={head} onChange={setHead} />
        </div>
      </header>

      <section className="seeds-hero">
        <div className="seeds-stage">
          <PolvoCharacter
            spec={spec}
            size={240}
            expression={agentAvatarExpression(state)}
            alive={animated && state === "idle"}
            animated={animated}
          />
        </div>
        <div className="seeds-controls">
          <Input label="Seed" value={seed} onChange={(e) => setSeed(e.target.value)} />
          <div className="seeds-row">
            <Button variant="secondary" onClick={() => setSeed(randomSeed())}>
              Random seed
            </Button>
          </div>
          <p className="note">{describe(spec)}</p>
          <SegmentedControl
            aria-label="State"
            size="sm"
            value={state}
            onValueChange={(v) => setState(v as AgentAvatarState)}
            options={AGENT_AVATAR_STATES.map((s) => ({ value: s, label: s }))}
          />
          <div className="seeds-sizes">
            {[20, 28, 40, 64, 96].map((s) => (
              <AgentAvatar key={s} seed={seed} look={look} size={s} state={state} animated={animated} />
            ))}
          </div>
        </div>
      </section>

      <section>
        <div className="bar">
          <h2>Wall</h2>
          <Button variant="secondary" onClick={() => setSeeds(wall())}>
            Shuffle
          </Button>
          <SegmentedControl
            aria-label="Wall size"
            size="sm"
            value={size}
            onValueChange={setSize}
            options={["24", "32", "48", "72", "96"].map((v) => ({ value: v, label: `${v}px` }))}
          />
          <p className="note">Click one to look at it up close.</p>
        </div>
        <div className="seeds-wall">
          {seeds.map((s) => (
            <button key={s} type="button" className="seeds-cell" onClick={() => setSeed(s)}>
              <AgentAvatar seed={s} look={look} size={px} state={state} animated={animated} />
              <span>{s}</span>
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2>Bundled team</h2>
        <div className="seeds-wall">
          {TEAM_SEEDS.map((id) => (
            <button key={id} type="button" className="seeds-cell" onClick={() => setSeed(id)}>
              <AgentAvatar seed={id} look={look} size={px} state={state} animated={animated} />
              <span>{id}</span>
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
