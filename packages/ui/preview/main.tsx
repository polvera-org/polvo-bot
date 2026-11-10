import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "./preview.css";
import { AgentAvatar, SegmentedControl, Switch, agentAvatarTraits } from "../src/index.js";

const NAMES = [
  "Planner",
  "Researcher",
  "Reviewer",
  "Builder",
  "Writer",
  "Editor",
  "Scout",
  "Archivist",
  "Finance Bot",
  "Scheduler",
  "Tester",
  "Designer",
  "Analyst",
  "Curator",
  "Translator",
  "Librarian",
  "Ops",
  "Deployer",
  "Inbox",
  "Recruiter",
  "Support",
  "Sales",
  "Legal",
  "Security",
  "Data Wrangler",
  "Summariser",
  "Fact Checker",
  "Illustrator",
  "Narrator",
  "Producer",
  "Coach",
  "Tutor",
  "Pulse",
  "Digest",
  "Watcher",
  "Triage",
  "Refactorer",
  "Migrator",
  "Indexer",
  "Crawler",
  "Notetaker",
  "Minutes",
  "Budget",
  "Forecaster",
  "Reconciler",
  "Auditor",
  "Linter",
  "Profiler",
  "Benchmarker",
  "Release",
  "Changelog",
  "Docs",
  "Onboarding",
  "Survey",
  "Moderator",
  "Outreach",
  "Partnerships",
  "Community",
  "Brand",
  "Polvo",
];
const SIZES = [24, 40, 64, 128] as const;

/**
 * Light and dark side by side: copy every --polvo-* custom property from the theme's `:root`
 * and `:root[data-theme="dark"]` rules onto the two panes, so colours still come only from
 * tokens.css and the panes ignore the OS theme.
 */
function scopeThemes(): string {
  const light: string[] = [];
  const dark: string[] = [];
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        const target =
          rule.selectorText === ":root"
            ? light
            : rule.selectorText === ':root[data-theme="dark"]'
              ? dark
              : null;
        if (!target) continue;
        for (const prop of Array.from(rule.style)) {
          if (prop.startsWith("--polvo-"))
            target.push(`${prop}: ${rule.style.getPropertyValue(prop)};`);
        }
      } else if ("cssRules" in rule && !(rule instanceof CSSMediaRule)) {
        walk((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      // cross-origin sheet: not ours
    }
  }
  return `.pane--light{color-scheme:light;${light.join("")}}.pane--dark{color-scheme:dark;${dark.join("")}}`;
}

// the CSS imports above have injected their sheets by the time this module body runs
const SCOPED = scopeThemes();

function Pane({
  theme,
  animated,
  working,
}: {
  theme: "light" | "dark";
  animated: boolean;
  working: boolean;
}) {
  return (
    <section className={`pane pane--${theme}`}>
      <h2>{theme}</h2>
      {SIZES.map((size) => (
        <div key={size} className="wall-block">
          <h3>{size}px</h3>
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
        </div>
      ))}
      <div className="wall-block">
        <h3>a list at 32px (md), the first 30</h3>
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
      </div>
      <div className="wall-block">
        <h3>named sizes: xs 20 · sm 24 · md 32 · lg 40 · xl 96 · 2xl 128</h3>
        <div className="wall wall--baseline">
          {(["xs", "sm", "md", "lg", "xl", "2xl"] as const).map((s) => (
            <AgentAvatar key={s} seed="Planner" size={s} animated={animated} />
          ))}
        </div>
      </div>
    </section>
  );
}

function App() {
  const [animated, setAnimated] = useState(true);
  const [working, setWorking] = useState(false);
  const [layout, setLayout] = useState("both");

  return (
    <main>
      <style>{SCOPED}</style>
      <header className="bar">
        <h1>Agent avatars</h1>
        <Switch label="Animated (idle)" checked={animated} onCheckedChange={setAnimated} />
        <Switch label="Every 7th working" checked={working} onCheckedChange={setWorking} />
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
        <p className="note">
          Motion stops under prefers-reduced-motion. Hover an avatar for its seed.
        </p>
      </header>
      <div className={`panes panes--${layout}`}>
        {layout !== "dark" && <Pane theme="light" animated={animated} working={working} />}
        {layout !== "light" && <Pane theme="dark" animated={animated} working={working} />}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
