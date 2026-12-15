// The "Add a folder" sheet, shared by Settings › Folders and the Folders tab.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@polvo/ui";
import { describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { AddFolderSheet } from "../src/components/AddFolderSheet";
import { SPACE } from "../src/mock/fixtures/ids";
import { T, type SpaceRow, type WorkspaceRow } from "../src/mock/types";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";
import { MemoryRouter } from "react-router";

function open(onAdded = vi.fn(), role: "owner" | "member" = "owner") {
  const server = startMockServer();
  server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role });
  setActiveSpaceId(SPACE.polvera);
  const onClose = vi.fn();
  const client = createQueryClient();
  client.setDefaultOptions({
    ...client.getDefaultOptions(),
    queries: { ...client.getDefaultOptions().queries, retry: false },
  });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <AddFolderSheet open onClose={onClose} onAdded={onAdded} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { server, onClose, onAdded };
}

const add = () => userEvent.click(screen.getByRole("button", { name: "Add folder" }));

/** The folder picker's list of the open folder. */
const listing = async () => within(await screen.findByRole("region", { name: /^Folders in / }));
const listed = async () => (await listing()).getAllByRole("button").map((b) => b.textContent);
const openFolder = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click((await listing()).getByRole("button", { name }));
const openAt = async (path: string) =>
  waitFor(() =>
    expect(screen.getByRole("region", { name: `Folders in ${path}` })).toBeInTheDocument(),
  );

describe("AddFolderSheet", () => {
  it("adds a new empty folder and hands it to onAdded", async () => {
    const user = userEvent.setup();
    const { onAdded, onClose } = open();
    await user.type(screen.getByLabelText("Name"), "Scratch pad");
    await add();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded.mock.calls[0]![0]).toMatchObject({
      name: "Scratch pad",
      source: { kind: "path", path: "~/polvo-workspaces/scratch-pad" },
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("browses the folders of the computer running polvo, from its home folder", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("radio", { name: "A folder I have" }));
    expect(
      screen.getByText("These are the folders on the computer running polvo."),
    ).toBeInTheDocument();
    await openAt("/home/you");
    // Folders only, no dot-folders, never the sensitive ones; no typed path in sight.
    expect(await listed()).toEqual(["Documents", "Pictures", "work"]);
    expect(screen.queryByLabelText("Paste a path")).toBeNull();
    const crumbs = within(screen.getByRole("navigation", { name: "Open folder" }));
    expect(crumbs.getAllByRole("button").map((b) => b.textContent)).toEqual(["/", "home", "you"]);
    expect(crumbs.getByRole("button", { name: "you" })).toHaveAttribute("aria-current", "location");

    await openFolder(user, "work");
    await openAt("/home/you/work");
    expect(await listed()).toEqual(["My Site", "polvera-book", "website", "zine-notes"]);
    await user.click(screen.getByRole("button", { name: "Up" }));
    await openAt("/home/you");
    await user.click(
      within(screen.getByRole("navigation", { name: "Open folder" })).getByRole("button", {
        name: "/",
      }),
    );
    await openAt("/");
    expect(await listed()).toEqual(["home", "opt", "srv"]);
    expect(screen.getByRole("button", { name: "Up" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Home" }));
    await openAt("/home/you");
  });

  it("shows dot-folders with Show hidden, and never the sensitive ones", async () => {
    const user = userEvent.setup();
    const { server } = open();
    await user.click(screen.getByRole("radio", { name: "A folder I have" }));
    await openAt("/home/you");
    const toggle = screen.getByRole("switch", { name: "Show hidden" });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(async () => expect(await listed()).toContain(".config"));
    expect(await listed()).toEqual([".config", ".local", "Documents", "Pictures", "work"]);
    await user.click(toggle);
    await waitFor(async () => expect(await listed()).not.toContain(".config"));
    // Asking for one by path is refused too.
    const res = await server.fetch("/api/workspaces/browse?path=%7E%2F.ssh&showHidden=1", {
      headers: { "x-space-id": SPACE.polvera },
    });
    expect(res.status).toBe(403);
  });

  it("picking a folder fills it in and suggests its name, and adds nothing until Add folder", async () => {
    const user = userEvent.setup();
    const { server, onAdded } = open();
    const folders = () => server.db.table<WorkspaceRow>(T.workspaces).all().length;
    const before = folders();
    await user.click(screen.getByRole("radio", { name: "A folder I have" }));
    await openFolder(user, "work");
    await openFolder(user, "My Site");
    await openAt("/home/you/work/My Site");
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    // The pick is shown, the name suggested, and nothing was sent.
    expect(screen.getByText("/home/you/work/My Site")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("My Site");
    expect(screen.getByRole("button", { name: "Use this folder" })).toBeDisabled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(folders()).toBe(before);

    // The owner renames it, then confirms.
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Site");
    await add();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded.mock.calls[0]![0]).toMatchObject({
      name: "Site",
      source: { kind: "path", path: "/home/you/work/My Site" },
    });
  });

  it("keeps a name the owner typed when they pick, and follows picks otherwise", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("radio", { name: "A folder I have" }));
    await openFolder(user, "work");
    await openAt("/home/you/work");
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    expect(screen.getByLabelText("Name")).toHaveValue("work");
    await openFolder(user, "website");
    await openAt("/home/you/work/website");
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    expect(screen.getByLabelText("Name")).toHaveValue("website");
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Shop front");
    await user.click(screen.getByRole("button", { name: "Up" }));
    await openAt("/home/you/work");
    await user.click(screen.getByRole("button", { name: "Use this folder" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Shop front");
  });

  it("asks for a folder when none was picked", async () => {
    const user = userEvent.setup();
    const { onAdded } = open();
    await user.click(screen.getByRole("radio", { name: "A folder I have" }));
    await openAt("/home/you");
    await user.type(screen.getByLabelText("Name"), "Something");
    await add();
    expect(
      await screen.findByText("Pick a folder, or paste its path under Advanced."),
    ).toBeInTheDocument();
    expect(onAdded).not.toHaveBeenCalled();
  });

  it("still takes a pasted path under Advanced", async () => {
    const user = userEvent.setup();
    const { onAdded } = open();
    await user.click(screen.getByRole("radio", { name: "A folder I have" }));
    await user.click(screen.getByRole("button", { name: /^Advanced/ }));
    await user.type(screen.getByLabelText("Paste a path"), "~/work/My Site/");
    expect(screen.getByText("~/work/My Site/")).toBeInTheDocument();
    await add();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded.mock.calls[0]![0]).toMatchObject({
      name: "my-site",
      source: { kind: "path", path: "~/work/My Site/" },
    });
  });

  it("says to connect GitHub first when GitHub is not connected", async () => {
    const user = userEvent.setup();
    const { server } = open();
    await server.fetch("/api/plugins/github/demo", {
      method: "POST",
      body: JSON.stringify({ scenario: "no_token" }),
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    });
    await user.click(screen.getByRole("radio", { name: "From GitHub" }));
    expect(await screen.findByText(/Connect GitHub first/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open GitHub settings" })).toHaveAttribute(
      "href",
      "/settings/github",
    );
  });

  it("offers a member only GitHub, and the mock declines a path for them", async () => {
    const { server } = open(vi.fn(), "member");
    await waitFor(() =>
      expect(screen.queryByRole("radio", { name: "A folder I have" })).toBeNull(),
    );
    expect(screen.queryByRole("radio", { name: "A new empty folder" })).toBeNull();
    expect(screen.getByRole("radio", { name: "From GitHub" })).toBeChecked();
    const res = await server.fetch("/api/workspaces", {
      method: "POST",
      body: JSON.stringify({ name: "x", source: { kind: "path", path: "~/x" } }),
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    });
    expect(res.status).toBe(403);
  });
});
