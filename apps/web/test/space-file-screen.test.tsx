// /folders/space/*: one file of the space's own polvo files, by root handle, handle never shown.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getSpaceFile, getSpaceRoots, saveSpaceFile } from "../src/api/spaceFiles";
import { SPACE } from "../src/mock/fixtures/ids";
import { T, type SpaceRow } from "../src/mock/types";
import { spaceFileUrl } from "../src/routes/folders/spaceUrls";
import { renderApp } from "./helpers";

// a too-large answer the mock has no file for: the real hook, its data swapped on demand
const override = vi.hoisted(() => ({ big: false, crlf: false }));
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
      if (override.crlf && q.data && q.data.content.kind === "text") {
        return {
          ...q,
          data: {
            ...q.data,
            content: { kind: "text", text: "one\r\ntwo\r\n" },
            editable: false,
            version: null,
            readOnlyReason: "line_endings",
          },
        } as typeof q;
      }
      return q;
    },
  };
});

// every request the app sends, to read a save's body
const sent = vi.hoisted(() => [] as { url: string; method: string; body: unknown }[]);
vi.mock("../src/api/transport", async (orig) => {
  const real = await orig<typeof import("../src/api/transport")>();
  return {
    ...real,
    transportFetch: (url: string, init: RequestInit) => {
      sent.push({
        url,
        method: init.method ?? "GET",
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return real.transportFetch(url, init);
    },
  };
});

/** The file's saves (the shell also PUTs its open tabs, `/api/me/tab-layout`). */
const saves = () => sent.filter((r) => r.method === "PUT" && /space-files/.test(r.url));

afterEach(() => {
  cleanup();
  override.big = false;
  override.crlf = false;
  sent.length = 0;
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

  it("an agent's MEMORY.md past what loads says how much is cut off; others say nothing", async () => {
    open("researcher/MEMORY.md");
    expect(await screen.findByRole("table")).toBeTruthy();
    const warn = await screen.findByText("This file is longer than what your agent loads.");
    const banner = warn.closest(".polvo-banner");
    expect(banner?.textContent).toContain(
      "Only the first 500 lines reach the agent at the start of a conversation; the remaining",
    );
    expect(banner?.textContent).toMatch(
      /the remaining \d+ lines are cut off\. Move detail into other files or the daily log\./,
    );
    cleanup();
    for (const p of ["zine-editor/MEMORY.md", "researcher/notes/todo.md"]) {
      open(p);
      await screen.findByRole("navigation", { name: "Path" });
      expect(screen.queryByText("This file is longer than what your agent loads.")).toBeNull();
      cleanup();
    }
  });

  it("keeps saying MEMORY.md is cut while it is edited, above the editor", async () => {
    const user = userEvent.setup();
    open("researcher/MEMORY.md");
    expect(await screen.findByRole("table")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const box = await screen.findByRole("textbox", { name: "Text of MEMORY.md" });
    const warn = screen.getByText("This file is longer than what your agent loads.");
    expect(warn.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a leftover memory folder no live agent owns answers as gone", async () => {
    open("former-3a9f0c52b7e1/MEMORY.md");
    expect(await screen.findByText("This folder isn't here any more.")).toBeTruthy();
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
      await screen.findByText(
        /This file is too large to show here \(2\.5 MB; the limit is 1\.0 MB\)\./,
      ),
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

describe("space file screen, edit", () => {
  const GLOSSARY = "shared/notes/glossary.md";
  const editor = () => screen.getByRole("textbox", { name: "Text of glossary.md" });

  async function startEditing() {
    const user = userEvent.setup();
    const view = open(GLOSSARY);
    await screen.findByRole("heading", { name: "Glossary" });
    await user.click(screen.getByRole("button", { name: "Edit" }));
    return { user, ...view };
  }

  it("Edit opens the text; Save is off until it changes; Save sends the version it started from", async () => {
    const { user } = await startEditing();
    const before = (await getSpaceFile(GLOSSARY)).version;
    expect(editor()).toHaveValue("# Glossary\n\n**Space**: a team's shared room.\n");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(editor(), "More.");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("glossary.md saved")).toBeInTheDocument();
    const put = saves()[0];
    expect(put?.url).toContain("/space-files/file");
    expect(put?.body).toEqual({
      path: GLOSSARY,
      text: "# Glossary\n\n**Space**: a team's shared room.\nMore.",
      version: before,
    });
    // back to reading, the new text shown
    expect(screen.queryByRole("textbox", { name: "Text of glossary.md" })).toBeNull();
    expect(await screen.findByText(/More\./)).toBeInTheDocument();
  });

  it("Cmd+S saves", async () => {
    const { user } = await startEditing();
    await user.type(editor(), "X");
    await user.keyboard("{Meta>}s{/Meta}");
    expect(await screen.findByText("glossary.md saved")).toBeInTheDocument();
    expect(saves().length > 0).toBe(true);
  });

  it("Cancel with no change goes straight back; with a change it asks first", async () => {
    const { user } = await startEditing();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type(editor(), "X");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    const ask = await screen.findByRole("dialog", { name: "Discard your changes?" });
    await user.click(within(ask).getByRole("button", { name: "Keep editing" }));
    expect((editor() as HTMLTextAreaElement).value).toContain("X");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Discard your changes?" })).getByRole(
        "button",
        { name: "Discard changes" },
      ),
    );
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(saves()).toEqual([]);
  });

  it("leaving the screen with unsaved text asks first", async () => {
    const { user, router } = await startEditing();
    await user.type(editor(), "X");
    void router.navigate("/folders");
    expect(
      await screen.findByRole("dialog", { name: "Leave without saving?" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(spaceFileUrl(GLOSSARY));
  });

  it("a file that changed meanwhile: a conflict banner, the text kept, Reload after a confirm", async () => {
    const { user } = await startEditing();
    await user.type(editor(), "Mine.");
    // an agent writes the file while the owner types
    const now = await getSpaceFile(GLOSSARY);
    await saveSpaceFile({
      path: GLOSSARY,
      text: "# Glossary\n\nAgent's words.\n",
      version: now.version!,
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("This file changed since you opened it.")).toBeInTheDocument();
    expect((editor() as HTMLTextAreaElement).value).toContain("Mine.");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect((await getSpaceFile(GLOSSARY)).content).toEqual({
      kind: "text",
      text: "# Glossary\n\nAgent's words.\n",
    });
    await user.click(screen.getByRole("button", { name: "Reload" }));
    const ask = await screen.findByRole("dialog", { name: "Reload and lose your edit?" });
    await user.click(within(ask).getByRole("button", { name: "Discard and reload" }));
    expect(await screen.findByText("Agent's words.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("a refusal that is not a conflict shows the server's words, not the conflict banner", async () => {
    const { user, server } = await startEditing();
    await user.type(editor(), "Mine.");
    // the owner's role changes while they type: the save is refused 403
    server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role: "member" });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Couldn't save glossary.md.")).toBeInTheDocument();
    expect(screen.getByText("Only the space's owner can edit these files.")).toBeInTheDocument();
    expect(screen.queryByText("This file changed since you opened it.")).toBeNull();
    expect((editor() as HTMLTextAreaElement).value).toContain("Mine.");
  });

  it("a member has no Edit and no Delete", async () => {
    const { server } = open(GLOSSARY);
    server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role: "member" });
    await screen.findByRole("heading", { name: "Glossary" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Edit" })).toBeNull());
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("a redacted text file has no Edit and says why", async () => {
    open("shared/notes/accounts.md");
    await screen.findByRole("heading", { name: "Accounts" });
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      screen.getByText(/Editing is off: some values in this file are hidden/),
    ).toBeInTheDocument();
  });

  it("a binary file has no Edit and says it is not text", async () => {
    open("shared/notes/scan.pdf");
    await screen.findByText("polvo can't show this file. It isn't text.");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByText(/Editing is off/)).toBeNull();
    expect(screen.getByText("Read only: this file is not text.")).toBeInTheDocument();
  });

  it("a file with Windows line endings has no Edit and says why", async () => {
    override.crlf = true;
    open(GLOSSARY);
    await screen.findByText(/Editing is off: this file has Windows line endings/);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
});

describe("space file screen, delete", () => {
  async function askDelete() {
    const user = userEvent.setup();
    const view = open("shared/notes/glossary.md");
    await screen.findByRole("heading", { name: "Glossary" });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete file…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete glossary.md?" });
    return { user, dialog, ...view };
  }

  it("the dialog names the path, says it can't be undone, and starts on Cancel", async () => {
    const { dialog } = await askDelete();
    expect(dialog).toHaveTextContent("notes/glossary.md");
    expect(dialog).toHaveTextContent("This can't be undone.");
    expect(dialog.textContent).not.toContain("shared/");
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus(),
    );
  });

  it("Cancel and Escape keep the file", async () => {
    const { user, dialog } = await askDelete();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete file…" }));
    await screen.findByRole("dialog", { name: "Delete glossary.md?" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.some((r) => r.method === "DELETE")).toBe(false);
    expect((await getSpaceFile("shared/notes/glossary.md")).bytes).toBeGreaterThan(0);
  });

  it("Delete file deletes it, closes its tab and leaves for Folders", async () => {
    const { user, dialog, router } = await askDelete();
    expect(
      await screen.findByRole("tab", { name: "glossary.md, in Shared knowledge" }),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Delete file" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/folders"));
    const del = sent.find((r) => r.method === "DELETE");
    expect(del?.url).toContain("path=shared%2Fnotes%2Fglossary.md");
    await expect(getSpaceFile("shared/notes/glossary.md")).rejects.toMatchObject({ status: 404 });
    expect(screen.queryByRole("tab", { name: "glossary.md, in Shared knowledge" })).toBeNull();
  });
});
