// A folder's target branch: the line on the Folders screen and the dialog that changes it, through
// the mock API. New conversations start from it and pull requests go into it.
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { T } from "../src/mock/types";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

describe("a folder's target branch", () => {
  it("is shown, changed in the dialog and kept; a bad name cannot be saved", async () => {
    const u = user();
    const { server } = renderApp("/settings/workspaces", { spaceId: SPACE.cobu });
    const row = () =>
      server.db.table<{ id: string; name: string; defaultBranch: string }>(T.workspaces).get(WORKSPACE.cobuSite)!;
    const name = row().name;
    /** The folder's own row: the space has more than one folder. */
    const folder = async () =>
      (await screen.findByRole("button", { name: `More for ${name}` })).closest<HTMLElement>(".set-folder")!;
    const line = async () => within(await folder()).getByTestId("target-branch");
    // The target branch waits under the folder's Advanced.
    await u.click(within(await folder()).getByRole("button", { name: /^Advanced/ }));
    expect(await line()).toHaveTextContent("Work starts from main, and pull requests go into it");

    const open = async () => {
      await u.click(screen.getByRole("button", { name: `More for ${name}` }));
      await u.click(await screen.findByRole("menuitem", { name: "Target branch…" }));
      return screen.findByRole("dialog", { name: `Target branch for ${name}` });
    };

    let dialog = await open();
    const field = within(dialog).getByLabelText("Target branch");
    expect(field).toHaveValue("main");
    await u.clear(field);
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    await u.type(field, "my branch");
    expect(within(dialog).getByText("That is not a branch name.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    await u.clear(field);
    await u.type(field, " dev ");
    await u.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(async () =>
      expect(await line()).toHaveTextContent("Work starts from dev, and pull requests go into it"),
    );
    expect(row().defaultBranch).toBe("dev");

    dialog = await open();
    expect(within(dialog).getByLabelText("Target branch")).toHaveValue("dev");
  });

  it("says in the dialog when the remote has no such branch, and warns when it could not tell (#227)", async () => {
    const u = user();
    const app = renderApp("/settings/workspaces", { spaceId: SPACE.cobu });
    const row = () =>
      app.server.db.table<{ id: string; name: string; defaultBranch: string }>(T.workspaces).get(WORKSPACE.cobuSite)!;
    const name = row().name;
    const open = async () => {
      await u.click(await screen.findByRole("button", { name: `More for ${name}` }));
      await u.click(await screen.findByRole("menuitem", { name: "Target branch…" }));
      return screen.findByRole("dialog", { name: `Target branch for ${name}` });
    };

    // Refused: said under the field, the dialog stays open, nothing saved.
    let dialog = await open();
    const field = within(dialog).getByLabelText("Target branch");
    await u.clear(field);
    await u.type(field, "nope");
    await u.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(
      await within(dialog).findByText(
        `"${name}" has no branch "nope" on its remote. Make the branch there first, or pick one it has.`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: `Target branch for ${name}` })).toBeInTheDocument();
    expect(row().defaultBranch).toBe("main");
    // Typing again clears the refusal.
    await u.type(field, "x");
    expect(within(dialog).queryByText(/has no branch "nope"/)).toBeNull();

    // Could not be checked (the remote could not be read): saved, and the warning says why.
    const warning =
      `Saved, but polvo could not check that "staging" exists: polvo could not reach the remote. If it does not, new conversations in "${name}" will not start.`;
    const real = app.server.fetch;
    app.server.fetch = async (url, init) => {
      const res = await real(url, init);
      if (init?.method !== "PATCH" || !/\/workspaces\//.test(String(url))) return res;
      return new Response(JSON.stringify({ ...(await res.json()), warning }), {
        status: res.status,
        headers: { "content-type": "application/json" },
      });
    };
    await u.clear(field);
    await u.type(field, "staging");
    await u.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(
      await within(screen.getByRole("status", { name: "Notifications" })).findByText(warning),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: `Target branch for ${name}` })).toBeNull());
    expect(row().defaultBranch).toBe("staging");
    dialog = await open();
    expect(within(dialog).getByLabelText("Target branch")).toHaveValue("staging");
  });
});
