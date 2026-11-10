import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "./preview.css";
import { SegmentedControl, Switch } from "../src/index.js";
import { PANE_HEIGHT_MESSAGE, paneUrl, type Backdrop, type Theme } from "./data.js";

/**
 * The shell: controls plus one iframe per theme. Each iframe sets `data-theme` on its own root,
 * so the real theme selectors in tokens.css apply as written, whatever shape that file takes.
 * Nothing here copies or rewrites tokens.
 */
function App() {
  const [animated, setAnimated] = useState(true);
  const [working, setWorking] = useState(false);
  const [layout, setLayout] = useState("both");
  const [backdrop, setBackdrop] = useState<Backdrop>("theme");
  const [heights, setHeights] = useState<Record<string, number>>({});

  useEffect(() => {
    const onMessage = (e: MessageEvent<unknown>) => {
      const data = e.data as { type?: string; theme?: string; height?: number } | null;
      if (data?.type !== PANE_HEIGHT_MESSAGE || !data.theme || !data.height) return;
      const { theme, height } = data;
      setHeights((h) => (h[theme] === height ? h : { ...h, [theme]: height }));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const themes: Theme[] = layout === "both" ? ["light", "dark"] : [layout as Theme];

  return (
    <main>
      <header className="bar">
        <h1>Agent avatars</h1>
        <Switch label="Animated (idle)" checked={animated} onCheckedChange={setAnimated} />
        <Switch label="Every 7th working (wall)" checked={working} onCheckedChange={setWorking} />
        <SegmentedControl
          aria-label="Themes"
          size="sm"
          value={layout}
          onValueChange={setLayout}
          options={[
            { value: "both", label: "Both" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
        <SegmentedControl
          aria-label="Dark page"
          size="sm"
          value={backdrop}
          onValueChange={(v) => setBackdrop(v as Backdrop)}
          options={[
            { value: "theme", label: "Dark: theme bg" },
            { value: "night", label: "Night" },
            { value: "neutral", label: "Near-black" },
          ]}
        />
        <p className="note">
          Motion stops under prefers-reduced-motion. Hover an avatar for its seed.
        </p>
      </header>
      <div className={`panes panes--${layout}`}>
        {themes.map((theme) => (
          <iframe
            key={theme}
            className="pane-frame"
            title={`${theme} theme`}
            src={paneUrl({ theme, animated, working, backdrop })}
            style={{ height: heights[theme] ?? 2400 }}
          />
        ))}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
