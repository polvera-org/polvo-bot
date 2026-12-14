// /folders/space/*: one file of the space's own polvo files, by root handle, handle never shown.
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getSpaceRoots } from "../src/api/spaceFiles";
import { SPACE } from "../src/mock/fixtures/ids";
import { FORMER_HANDLE } from "../src/mock/fixtures/spaceFiles";
import { spaceFileUrl } from "../src/routes/folders/spaceUrls";
import { renderApp } from "./helpers";

// a too-large answer the mock has no file for: the real hook, its data swapped on demand
const override = vi.hoisted(() => ({ big: false }));
vi.mock("../src/api/spaceFiles", async (orig) => {
  const real = await orig<typeof import("../src/api/spaceFiles")>();
  return {
    ...real,
    useSpaceFile: (path: string) => {
      const q = real.useSpaceFile(path);
      if (override.big && q.data) {
        return {
          ...q,
          data: { ...q.data, bytes: 2_500_000, content: { kind: "too_large", limit: 1_048_576 } },
        } as typeof q;
      }
      return q;
    },
  };
});

afterEach(() => {
  cleanup();
  override.big = false;
});

const open = (path: string) => renderApp(spaceFileUrl(path), { spaceId: SPACE.polvera });

async function agentRoot() {
  const roots = await getSpaceRoots();
  const agent = roots.roots.find((r) => r.kind === "agent");
  if (!agent) throw new Error("the mock has no agent root");
  return agent;
}

const crumbs = () => screen.getByRole("navigation", { name: "Path" }).textContent ?? "";

describe("space file screen, up", () => {
  it("phone: Up lands on the space's folders; wide has no Back", async () => {
    const user = userEvent.setup();
    const { router } = renderApp(spaceFileUrl("shared/notes/glossary.md"), {
      spaceId: SPACE.polvera,
      viewport: "phone",
    });
    await screen.findByRole("heading", { name: "Glossary" });
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/folders/space"));
    cleanup();
    vi.unstubAllGlobals();
    open("shared/notes/glossary.md");
    await screen.findByRole("heading", { name: "Glossary" });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });
});

describe("space file screen", () => {
  it("a shared file: the space's name, the root's name, the path; the handle is not text", async () => {
    open("shared/notes/glossary.md");
    expect(await screen.findByRole("heading", { name: "Glossary" })).toBeTruthy();
    expect(crumbs()).toBe("polveraShared knowledgenotesglossary.md");
    expect(document.body.textContent).not.toContain("shared/");
  });

  it("an agent's MEMORY.md: the agent's name, a table rendered", async () => {
    open("shared/INDEX.md"); // starts the mock server so the roots can be read
    const a = await agentRoot();
    cleanup();
    open(`${a.handle}/MEMORY.md`);
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(crumbs()).toContain(a.label);
    expect(crumbs()).toContain("MEMORY.md");
    expect(document.body.textContent).not.toContain(`${a.handle}/`);
  });

  it("a former agent's file shows 'Former agent', never the hashed handle", async () => {
    open(`${FORMER_HANDLE}/MEMORY.md`);
    expect(await screen.findByRole("heading", { name: "Memory" })).toBeTruthy();
    expect(crumbs()).toContain("Former agent");
    expect(document.body.textContent).not.toContain(FORMER_HANDLE);
  });

  it("an unknown handle: this folder isn't here any more", async () => {
    open("nobody-here/MEMORY.md");
    expect(await screen.findByText("This folder isn't here any more.")).toBeTruthy();
  });

  it("a missing file in a known root says the file is gone", async () => {
    open("shared/nope.md");
    expect(await screen.findByText("This file isn't here any more.")).toBeTruthy();
  });

  it("a binary file", async () => {
    open("shared/notes/scan.pdf");
    expect(await screen.findByText("polvo can't show this file. It isn't text.")).toBeTruthy();
  });

  it("a too large file", async () => {
    override.big = true;
    open("shared/INDEX.md");
    expect(
      await screen.findByText(/This file is too large to show here \(2\.5 MB; the limit is 1\.0 MB\)\./),
    ).toBeTruthy();
  });

  it("Copy path copies the path without the handle", async () => {
    const user = userEvent.setup();
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: write } });
    open("shared/notes/glossary.md");
    await screen.findByRole("heading", { name: "Glossary" });
    await user.click(screen.getByRole("button", { name: "Copy path" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith("notes/glossary.md"));
    vi.unstubAllGlobals();
  });

  it("/folders/space/x does not reach the folder file screen", async () => {
    renderApp("/folders/space/x", { spaceId: SPACE.polvera });
    expect(await screen.findByText("This isn't a file polvo can open.")).toBeTruthy();
    expect(screen.queryByText("On disk")).toBeNull();
    expect(screen.queryByText("polvo's copy")).toBeNull();
  });
});
