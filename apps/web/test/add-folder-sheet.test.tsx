// The "Add a folder" sheet, shared by Settings › Folders and the Folders tab.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { GITHUB_ADDRESS_PROBLEM, GITHUB_ADDRESS_WITH_LOGIN } from "@polvo/shared";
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

/** GitHub with no token: its repository list cannot be read. */
const disconnectGithub = (server: ReturnType<typeof startMockServer>) =>
  server.fetch("/api/plugins/github/demo", {
    method: "POST",
    body: JSON.stringify({ scenario: "no_token" }),
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
  });

const pickRepo = async (user: ReturnType<typeof userEvent.setup>, option: string) => {
  await user.click(await screen.findByRole("combobox", { name: /Or pick one of yours/ }));
  await user.click(await screen.findByRole("option", { name: option }));
};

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
    await disconnectGithub(server);
    await user.click(screen.getByRole("radio", { name: "From GitHub" }));
    expect(await screen.findByText(/Connect GitHub first/)).toBeInTheDocument();
    // GitHub has its own place since #625.
    expect(screen.getByRole("link", { name: "Open GitHub" })).toHaveAttribute("href", "/github");
    expect(screen.queryByRole("combobox", { name: /Or pick one of yours/ })).toBeNull();
  });

  it.each([
    ["https://github.com/octocat/Hello-World", "hello-world", "octocat/Hello-World"],
    ["https://github.com/octocat/Hello-World.git/", "hello-world", "octocat/Hello-World"],
    ["git@github.com:octocat/Spoon-Knife.git", "spoon-knife", "octocat/Spoon-Knife"],
    ["git@github.com:octocat/Spoon-Knife", "spoon-knife", "octocat/Spoon-Knife"],
  ])(
    "adds a public repository by its pasted address %s, with GitHub not connected (#627)",
    async (pasted, name, fullName) => {
      const user = userEvent.setup();
      const { server, onAdded } = open();
      await disconnectGithub(server);
      await user.click(screen.getByRole("radio", { name: "From GitHub" }));
      await screen.findByText(/Connect GitHub first/);
      await user.type(screen.getByLabelText("Repository address"), pasted);
      expect(screen.getByLabelText("Name")).toHaveAttribute("placeholder", name);
      await add();
      await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
      expect(onAdded.mock.calls[0]![0]).toMatchObject({
        name,
        source: { kind: "clone", url: `https://github.com/${fullName}.git` },
        status: "cloning",
      });
    },
  );

  it("picks one of the connected account's repositories, and the pick fills the address", async () => {
    const user = userEvent.setup();
    const { onAdded } = open();
    await user.click(screen.getByRole("radio", { name: "From GitHub" }));
    await pickRepo(user, "nicolas/dotfiles · private");
    expect(screen.getByLabelText("Repository address")).toHaveValue(
      "https://github.com/nicolas/dotfiles",
    );
    expect(screen.getByLabelText("Name")).toHaveAttribute("placeholder", "dotfiles");
    // A pasted address of one of them shows as picked; another one clears the pick.
    await user.clear(screen.getByLabelText("Repository address"));
    await user.type(
      screen.getByLabelText("Repository address"),
      "git@github.com:polvera-org/site.git",
    );
    expect(screen.getByRole("combobox", { name: /Or pick one of yours/ })).toHaveTextContent(
      "polvera-org/site",
    );
    await user.clear(screen.getByLabelText("Repository address"));
    await user.type(
      screen.getByLabelText("Repository address"),
      "https://github.com/octocat/linguist",
    );
    expect(screen.getByRole("combobox", { name: /Or pick one of yours/ })).not.toHaveTextContent(
      "polvera-org/site",
    );
    await add();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded.mock.calls[0]![0]).toMatchObject({
      name: "linguist",
      source: { kind: "clone", url: "https://github.com/octocat/linguist.git" },
    });
  });

  it("says what is wrong with a malformed address before adding, and adds nothing", async () => {
    const user = userEvent.setup();
    const { onAdded } = open();
    await user.click(screen.getByRole("radio", { name: "From GitHub" }));
    await add();
    expect(
      await screen.findByText("Paste a repository address, or pick one of yours."),
    ).toBeInTheDocument();

    const field = screen.getByLabelText("Repository address");
    await user.type(field, "https://github.com/acme");
    await user.tab();
    expect(await screen.findByText(GITHUB_ADDRESS_PROBLEM)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, "https://gitlab.com/acme/app.git");
    expect(screen.getByText(GITHUB_ADDRESS_PROBLEM)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, "https://me:ghp_x@github.com/acme/app");
    expect(screen.getByText(GITHUB_ADDRESS_WITH_LOGIN)).toBeInTheDocument();
    await add();
    expect(onAdded).not.toHaveBeenCalled();

    await user.clear(field);
    await user.type(field, "https://github.com/acme/app");
    expect(screen.queryByText(GITHUB_ADDRESS_PROBLEM)).toBeNull();
    expect(screen.queryByText(GITHUB_ADDRESS_WITH_LOGIN)).toBeNull();
  });

  it("the git address under Advanced refuses a github.com address that names no repository", async () => {
    const user = userEvent.setup();
    const { onAdded } = open();
    await user.click(screen.getByRole("button", { name: /^Advanced/ }));
    const field = screen.getByLabelText("Copy from a git address");
    await user.type(field, "https://github.com/acme/app/pulls");
    await user.tab();
    expect(await screen.findByText(GITHUB_ADDRESS_PROBLEM)).toBeInTheDocument();
    await add();
    expect(onAdded).not.toHaveBeenCalled();
    // Other hosts are git's to read: taken as written.
    await user.clear(field);
    await user.type(field, "git@git.example.com:acme/app.git");
    await add();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded.mock.calls[0]![0]).toMatchObject({
      name: "app",
      source: { kind: "clone", url: "git@git.example.com:acme/app.git" },
    });
  });

  it("the mock refuses a malformed GitHub address and saves the HTTPS one, like the API", async () => {
    const { server } = open();
    const post = (url: string) =>
      server.fetch("/api/workspaces", {
        method: "POST",
        body: JSON.stringify({ name: url.slice(-6), source: { kind: "clone", url } }),
        headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      });
    const bad = await post("https://github.com/acme");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { message: string } }).error.message).toBe(
      GITHUB_ADDRESS_PROBLEM,
    );
    const ok = await post("git@github.com:acme/app.git");
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { source: unknown }).source).toEqual({
      kind: "clone",
      url: "https://github.com/acme/app.git",
    });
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
