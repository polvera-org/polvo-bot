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
});
