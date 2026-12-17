// Diff with its review options: line numbers, colours and notes on a TypeScript, a SQL and a
// Markdown change, plus fenced code in Markdown on the same colours. `?theme=dark` for dark.
// Not part of the build.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "./preview.css";
import "./diff.css";
import { Diff, Markdown, type DiffLine } from "../src/index.js";

const q = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = q.get("theme") === "dark" ? "dark" : "light";

/** Unified-diff text (" ", "+", "-" first) numbered from `oldStart` / `newStart`. */
function lines(oldStart: number, newStart: number, text: string): DiffLine[] {
  let o = oldStart;
  let n = newStart;
  return text.split("\n").map((raw) => {
    const t = raw.slice(1);
    if (raw.startsWith("+")) return { kind: "added", text: t, newNo: n++ };
    if (raw.startsWith("-")) return { kind: "removed", text: t, oldNo: o++ };
    return { kind: "same", text: t, oldNo: o++, newNo: n++ };
  });
}

const TS = lines(
  118,
  118,
  ` /**
-  * Says when a day starts, in UTC.
+  * Says when a day starts, in the viewer's own time zone, so a run that ended at 23:30 in Maceió is listed under that day and not the next one.
   */
-export function formatDay(iso: string): string {
-  return iso.slice(0, 10);
+export function formatDay(iso: string, zone = "America/Maceio"): string {
+  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" });
+  return day.format(new Date(iso)); // 2026-12-16
 }

 const LIMIT = 1_000;`,
);

const SQL = lines(
  1,
  1,
  ` -- Each run's newest event, for the scorecard.
-SELECT id, status FROM runs WHERE space_id = $1;
+SELECT r.id, r.status, max(e.created_at) AS last_seen
+FROM runs r JOIN run_events e ON e.run_id = r.id
+WHERE r.space_id = $1 AND r.status <> 'deleted'
+GROUP BY r.id, r.status ORDER BY last_seen DESC LIMIT 50;`,
);

const MD = lines(
  10,
  10,
  ` ## Install

-Run \`pnpm install\`.
+Run \`pnpm install --frozen-lockfile\`, then **build** the packages the web app reads:
+
+- \`pnpm turbo run build --filter=@polvo/web^...\`
+- [the check guide](docs/checks.md) says which checks a change needs`,
);

const FENCED = [
  "A comment's suggestion:",
  "",
  "```ts",
  "// one place for the day",
  'export const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA");',
  "```",
  "",
  "```yaml",
  "retries: 3 # then give up",
  'name: "ci"',
  "```",
].join("\n");

function Note({ who, children }: { who: string; children: string }) {
  return (
    <div className="diff-note">
      <strong>{who}</strong>
      <p>{children}</p>
    </div>
  );
}

function App() {
  return (
    <main>
      <div className="bar">
        <h1>Diff</h1>
        <p className="note">showNumbers · highlight · notes · hideHeader</p>
      </div>
      <div className="panes diff-panes">
        <Diff
          path="site/src/lib/date.ts"
          hunks={[TS]}
          showNumbers
          highlight
          notes={{
            123: (
              <Note who="Vero · minor">
                The zone default hides a missing setting: take it from the space instead, and say so
                in the comment above.
              </Note>
            ),
          }}
        />
        <Diff path="db/migrations/0051_scorecard.sql" hunks={[SQL]} showNumbers highlight />
        <Diff
          path="README.md"
          hunks={[MD]}
          showNumbers
          highlight
          hideHeader
          notes={{ 14: <Note who="Ayan">Link checked.</Note> }}
        />
        <Diff path="site/src/lib/date.ts" hunks={[TS]} />
        <Markdown>{FENCED}</Markdown>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
