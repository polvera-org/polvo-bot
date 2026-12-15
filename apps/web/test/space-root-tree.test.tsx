// The space's own root: first row, roots by name with avatars, lazy folders, arrival selection.
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CubeIcon } from "@phosphor-icons/react/dist/csr/Cube";

import { createQueryClient } from "../src/api/queryClient";
import { type MockServer } from "../src/mock";
import { SPACE } from "../src/mock/fixtures/ids";
import { SpaceRootTree } from "../src/routes/folders/SpaceRootTree";
import { rootWords } from "../src/routes/folders/SpaceRootLabel";
import {
  isSpaceTabId,
  parseSpaceFileUrl,
  parseSpaceTabId,
  spaceFileUrl,
  spaceTabId,
} from "../src/routes/folders/spaceUrls";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

let server: MockServer;
beforeEach(() => {
  window.localStorage.clear();
  server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
});
afterEach(() => {
  server.dispose();
  setActiveSpaceId(null);
  vi.restoreAllMocks();
});

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function mount(at = "/folders") {
  const client = createQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <SpaceRootTree />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return view;
}

/** The Cube glyph's inner markup, drawn alone, to compare a row's icon with. */
function cubeSvg(): string {
  const { container, unmount } = render(<CubeIcon />);
  const html = container.querySelector("svg")!.innerHTML;
  unmount();
  return html;
}

const rows = () => screen.getAllByRole("treeitem");
const names = () =>
  rows().map((r) => within(r).getByText(/./, { selector: ".polvo-tree__label" }).textContent);

describe("space root tree", () => {
  it("its first row is the space's name, open, then shared knowledge and live agents by name", async () => {
    mount();
    await screen.findByText("Shared knowledge");
    await screen.findByText("polvera");
    const list = names();
    expect(list[0]).toBe("polvera");
    expect(list[1]).toBe("Shared knowledge");
    const agents = list.slice(2);
    expect(agents.length).toBeGreaterThan(0);
    expect(agents).toEqual([...agents].sort((a, b) => a.localeCompare(b)));
    expect(list).not.toContain("Former agent");
    expect(rows()[0]).toHaveAttribute("aria-expanded", "true");
  });

  it("the root is named for the space, never Polvo, and follows a switch", async () => {
    mount();
    expect(await screen.findByText("polvera")).toBeInTheDocument();
    expect(screen.queryByText("Polvo")).toBeNull();
    act(() => setActiveSpaceId(SPACE.cobu));
    expect(await screen.findByText("COBU")).toBeInTheDocument();
    expect(screen.queryByText("polvera")).toBeNull();
  });

  it("draws an avatar for each agent, a glyph for the space and shared", async () => {
    mount();
    await screen.findByText("Shared knowledge");
    const [space, shared, firstAgent] = rows();
    expect(space!.querySelector(".polvo-tree__icon svg")).not.toBeNull();
    // the space's own row wears the Cube, not the planet
    expect(space!.querySelector(".polvo-tree__icon svg")!.innerHTML).toBe(cubeSvg());
    expect(firstAgent!.querySelector(".polvo-tree__icon span")).not.toBeNull();
    expect(shared!.querySelector(".polvo-tree__icon svg")).not.toBeNull();
  });

  it("never shows a handle as text", async () => {
    const { container } = mount();
    await screen.findByText("Shared knowledge");
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/shop-assistant|lesson-writer|\bformer-/);
    expect(rootWords({ kind: "agent", label: "Quill" })).toBe("Quill, agent memory");
  });

  it("fetches a folder only when it opens", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText("Shared knowledge");
    expect(screen.queryByText("INDEX.md")).toBeNull();
    await user.click(screen.getByText("Shared knowledge"));
    expect(await screen.findByText("INDEX.md")).toBeInTheDocument();
    expect(screen.getByText("notes")).toBeInTheDocument();
    await user.click(screen.getByText("notes"));
    expect(await screen.findByText("house-style.md")).toBeInTheDocument();
  });

  it("a file row navigates to its space URL", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByText("Shared knowledge"));
    await user.click(await screen.findByText("INDEX.md"));
    expect(screen.getByTestId("where")).toHaveTextContent("/folders/space/shared/INDEX.md");
  });

  it("arriving at a space file URL opens its ancestors and selects it", async () => {
    mount(spaceFileUrl("shared/notes/glossary.md"));
    const row = await screen.findByRole("treeitem", { name: /glossary\.md/ });
    expect(row).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("house-style.md")).toBeInTheDocument();
  });

  it("remembers the open rows per space", async () => {
    const user = userEvent.setup();
    const first = mount();
    await user.click(await screen.findByText("Shared knowledge"));
    await screen.findByText("INDEX.md");
    first.unmount();
    mount();
    expect(await screen.findByText("INDEX.md")).toBeInTheDocument();
    expect(window.localStorage.getItem(`polvo.spaceRoot.v1.${SPACE.polvera}`)).toContain("shared");
  });

  it("bad stored JSON means nothing open", async () => {
    window.localStorage.setItem(`polvo.spaceRoot.v1.${SPACE.polvera}`, "{nope");
    mount();
    expect(await screen.findByText("polvera")).toBeInTheDocument();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveAttribute("aria-expanded", "false");
  });
});

describe("space urls", () => {
  it("round-trips a file url and a tab id", () => {
    const url = spaceFileUrl("quill/notes/a b.md");
    expect(url).toBe("/folders/space/quill/notes/a%20b.md");
    expect(parseSpaceFileUrl(url)).toBe("quill/notes/a b.md");
    expect(parseSpaceTabId(spaceTabId("quill/MEMORY.md"))).toBe("quill/MEMORY.md");
  });
  it("refuses everything else", () => {
    expect(parseSpaceFileUrl("/folders/space/quill")).toBeNull();
    expect(parseSpaceFileUrl("/folders/abc/x.md")).toBeNull();
    expect(parseSpaceFileUrl("/folders/space/a//b")).toBeNull();
    expect(isSpaceTabId("file:x")).toBe(false);
    expect(isSpaceTabId("space:quill")).toBe(false);
  });
});
