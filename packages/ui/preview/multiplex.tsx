// The multiplexing kit pieces together: a tab strip with a group tab (glyph, count, rename) and a
// context menu opened at the pointer. `?theme=dark` for dark; `?open=1` opens the menu at the
// middle of the strip; `?edit=1` starts the rename. Not part of the build.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "./preview.css";
import {
  ContextMenu,
  CountBadge,
  MenuItem,
  MenuSeparator,
  PaneGlyph,
  WindowTab,
  WindowTabs,
  type PaneGlyphRect,
} from "../src/index.js";

const q = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = q.get("theme") === "dark" ? "dark" : "light";

const ROW: PaneGlyphRect[] = [
  { id: "a", x: 0, y: 0, w: 0.5, h: 1 },
  { id: "b", x: 0.5, y: 0, w: 0.25, h: 1 },
  { id: "c", x: 0.75, y: 0, w: 0.25, h: 1 },
];
const GRID: PaneGlyphRect[] = [
  { id: "a", x: 0, y: 0, w: 0.5, h: 1 },
  { id: "b", x: 0.5, y: 0, w: 0.5, h: 0.5 },
  { id: "c", x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
];

function App() {
  const [selected, setSelected] = useState("g1");
  const [name, setName] = useState("Ayan + tabs.ts");
  const [editing, setEditing] = useState(q.get("edit") === "1");
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(
    q.get("open") === "1" ? { x: window.innerWidth / 2, y: 60 } : null,
  );
  const [last, setLast] = useState("");
  return (
    <main>
      <div
        className="bar"
        style={{ borderBottom: "1px solid var(--polvo-border)", marginBottom: 0 }}
      >
        <WindowTabs aria-label="Open tabs" onContextMenu={(e) => e.preventDefault()}>
          <WindowTab
            label="Zine Editor"
            accessibleName="Zine Editor"
            selected={selected === "c1"}
            onSelect={() => setSelected("c1")}
            onClose={() => {}}
            mark={<CountBadge count={2} />}
          />
          <WindowTab
            label={name}
            accessibleName={`${name}, group of 3`}
            selected={selected === "g1"}
            onSelect={() => setSelected("g1")}
            onClose={() => {}}
            media={<PaneGlyph rects={ROW} active={["b"]} />}
            count={3}
            editing={editing}
            onRename={(n) => {
              if (n) setName(n);
              setEditing(false);
              setLast(`onRename(${JSON.stringify(n)})`);
            }}
            renameLabel="Group name"
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY });
            }}
            onDoubleClick={() => setEditing(true)}
          />
          <WindowTab
            label="Pairing"
            accessibleName="Pairing"
            selected={selected === "g2"}
            onSelect={() => setSelected("g2")}
            media={<PaneGlyph rects={GRID} active={["a"]} />}
            count={3}
          />
        </WindowTabs>
      </div>
      <p className="note">
        Right-click (or long-press) a group tab; double-click it to rename. {last}
      </p>
      <p className="note" style={{ display: "flex", gap: 16, alignItems: "center" }}>
        {[16, 20, 24, 32].map((s) => (
          <PaneGlyph key={s} rects={GRID} active={["a"]} size={s} />
        ))}
      </p>
      <ContextMenu
        open={menu !== null}
        point={menu ?? { x: 0, y: 0 }}
        onClose={() => setMenu(null)}
        aria-label="Tab menu"
      >
        <MenuItem shortcut="Alt+W">Close group</MenuItem>
        <MenuItem>Close other tabs</MenuItem>
        <MenuSeparator />
        <MenuItem shortcut="Alt+\">Split right</MenuItem>
        <MenuItem shortcut="Alt+-" disabled>
          Split below
        </MenuItem>
        <MenuSeparator />
        <MenuItem shortcut="Alt+R" onSelect={() => setEditing(true)}>
          Rename group
        </MenuItem>
        <MenuItem>Ungroup into tabs</MenuItem>
      </ContextMenu>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
