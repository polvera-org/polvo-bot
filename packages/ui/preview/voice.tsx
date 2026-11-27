/*
 * The character in a call, for review in a browser: `pnpm --filter @polvo/ui preview:avatars`, then
 * http://localhost:4405/voice.html (`?theme=dark` for dark, `?style=dither` for the portrait). The
 * live characters are mounted with the chosen style's `mount`, not with React; a fake voice feeds
 * `setLevel`. `dither` loads through the registry, as the app loads it (its chunk, then its mesh).
 */
import {
  CHARACTER_STATES,
  EMOTIONS,
  getStyle,
  listStyles,
  polvoSpecOfLook,
  polvoStyle,
  type CharacterHandle,
  type CharacterState,
  type CharacterStyle,
  type Emotion,
} from "@polvo/character";
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "./preview.css";
import { PolvoCharacter, SegmentedControl, Switch } from "../src/index.js";

const LIVE_SIZES = [200, 96, 48] as const;
const SEEDS = ["polvo", "Planner", "Scout", "quill-writer"] as const;
const STILL_STATES = ["idle", "listening", "thinking", "talking"] as const;

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get("theme") === "dark" ? "dark" : "light";

/** A made-up voice: syllables about five a second, louder and softer words, a pause now and then. */
function fakeLevel(t: number): number {
  const phrase = t % 3.2;
  if (phrase > 2.5) return 0;
  const syllable = Math.max(0, Math.sin(t * Math.PI * 2 * 4.6));
  const word = 0.55 + 0.45 * Math.sin(t * 1.7) * Math.sin(t * 0.63 + 1);
  return Math.min(1, syllable * word * 1.1);
}

function Live({
  style,
  seed,
  size,
  state,
  emotion,
  voice,
  onLevel,
}: {
  style: CharacterStyle;
  seed: string;
  size: number;
  state: CharacterState;
  emotion: Emotion | "none";
  voice: boolean;
  onLevel?: (level: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const handle = useRef<CharacterHandle | null>(null);

  useEffect(() => {
    const h = style.mount(box.current!, style.defaultLook(seed));
    handle.current = h;
    return () => {
      h.dispose();
      handle.current = null;
    };
  }, [style, seed]);

  useEffect(() => {
    handle.current?.setState(state);
  }, [style, seed, state]);

  useEffect(() => {
    const h = handle.current;
    if (!h) return;
    if (emotion === "none") EMOTIONS.forEach((e) => h.express(e, 0));
    else h.express(emotion, 1);
  }, [style, seed, emotion]);

  useEffect(() => {
    if (!voice) {
      handle.current?.setLevel(0);
      onLevel?.(0);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const step = () => {
      const level = fakeLevel((performance.now() - start) / 1000);
      handle.current?.setLevel(level);
      onLevel?.(level);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [style, seed, voice, onLevel]);

  return <div ref={box} className="voice-live" style={{ width: size, height: size }} />;
}

function Avatar({ style, seed, size }: { style: CharacterStyle; seed: string; size: number }) {
  const source = style.avatar(style.defaultLook(seed), size);
  if (source.kind !== "svg") return <img src={source.url} width={size} height={size} alt="" />;
  // The markup is built by the style from numbers and token names only.
  return <span className="voice-avatar" dangerouslySetInnerHTML={{ __html: source.markup }} />;
}

function App() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? "light");
  const [styleId, setStyleId] = useState(params.get("style") ?? "polvo");
  // The last style to land (or fail), by id: a stale one shows as loading until the new one lands.
  const [loaded, setLoaded] = useState<{ id: string; style?: CharacterStyle; error?: string }>({
    id: polvoStyle.id,
    style: polvoStyle,
  });
  const style = loaded.id === styleId ? (loaded.style ?? null) : null;
  const failed = loaded.id === styleId ? (loaded.error ?? null) : null;
  const [seed, setSeed] = useState<string>("polvo");
  const [state, setState] = useState<CharacterState>("listening");
  const [emotion, setEmotion] = useState<Emotion | "none">("none");
  const [voice, setVoice] = useState(false);
  const [level, setLevel] = useState(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let live = true;
    getStyle(styleId).then(
      (s) => {
        if (live) setLoaded({ id: styleId, style: s });
      },
      (err: unknown) => {
        if (live) setLoaded({ id: styleId, error: String(err) });
      },
    );
    return () => {
      live = false;
    };
  }, [styleId]);

  return (
    <main>
      <header className="bar">
        <h1>Character in a call</h1>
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
        <SegmentedControl
          aria-label="Style"
          size="sm"
          value={styleId}
          onValueChange={setStyleId}
          options={listStyles().map((s) => ({ value: s.id, label: s.name }))}
        />
        <SegmentedControl
          aria-label="Agent"
          size="sm"
          value={seed}
          onValueChange={setSeed}
          options={SEEDS.map((s) => ({ value: s, label: s }))}
        />
      </header>
      <header className="bar">
        <SegmentedControl
          aria-label="State"
          size="sm"
          value={state}
          onValueChange={(v) => setState(v as CharacterState)}
          options={CHARACTER_STATES.map((s) => ({ value: s, label: s }))}
        />
        <SegmentedControl
          aria-label="Emotion"
          size="sm"
          value={emotion}
          onValueChange={(v) => setEmotion(v as Emotion | "none")}
          options={["none", ...EMOTIONS].map((e) => ({ value: e, label: e }))}
        />
        <Switch label="Fake voice (setLevel)" checked={voice} onCheckedChange={setVoice} />
        <p className="note" data-testid="level">
          level {level.toFixed(2)}
        </p>
      </header>

      {style ? null : <p className="note">{failed ?? `Loading the ${styleId} style...`}</p>}
      {style ? (
        <StyleWalls
          style={style}
          seed={seed}
          state={state}
          emotion={emotion}
          voice={voice}
          onLevel={setLevel}
        />
      ) : null}
    </main>
  );
}

function StyleWalls({
  style,
  seed,
  state,
  emotion,
  voice,
  onLevel,
}: {
  style: CharacterStyle;
  seed: string;
  state: CharacterState;
  emotion: Emotion | "none";
  voice: boolean;
  onLevel: (level: number) => void;
}) {
  return (
    <>
      <section className="wall-block">
        <h3>Live: {style.id} style's mount, no React in the character</h3>
        <p className="note">
          Talking with the fake voice on: the mouth follows the level and closes in the pauses.
          Listening: attentive eyes, the body nearly still. Motion stops under reduce motion.
        </p>
        <div className="wall wall--baseline voice-row">
          {LIVE_SIZES.map((size, i) => (
            <Live
              key={size}
              style={style}
              seed={seed}
              size={size}
              state={state}
              emotion={emotion}
              voice={voice}
              onLevel={i === 0 ? onLevel : undefined}
            />
          ))}
        </div>
      </section>

      {style.id === polvoStyle.id ? (
        <section className="wall-block">
          <h3>The four states as still frames (PolvoCharacter, animated off)</h3>
          <div className="wall wall--baseline voice-row">
            {STILL_STATES.map((s) => (
              <figure key={s} className="voice-figure">
                <PolvoCharacter
                  animated={false}
                  expression={s}
                  spec={polvoSpecOf(seed)}
                  size={96}
                />
                <figcaption className="note">{s}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ) : null}

      <section className="wall-block">
        <h3>avatar(look, size): the still picture, no animation loop</h3>
        <div className="wall wall--baseline voice-row">
          {SEEDS.flatMap((s) =>
            [24, 32, 48, 64].map((size) => (
              <Avatar key={`${s}-${size}`} style={style} seed={s} size={size} />
            )),
          )}
        </div>
      </section>
    </>
  );
}

/** The spec the style draws for a seed, for the React still frames beside the live ones. */
function polvoSpecOf(seed: string) {
  return polvoSpecOfLook(polvoStyle.defaultLook(seed));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
