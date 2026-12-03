// A folder's engineer settings (target branch, check command, "Open pull requests without
// asking") wait under one Advanced per folder, which counts what was changed. Switching pull
// requests without asking on asks first; off never asks; on is named on the folder's row, outside
// the disclosure (settings-simplify §5, invariant 5).
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import { T } from "../src/mock/types";
import { folderChanged, PRS_UNASKED_LABEL } from "../src/routes/settings/WorkspacesSettings";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

/** The card of the folder called `name`. */
const card = async (name: string) =>
  (await screen.findByRole("button", { name: `More for ${name}` })).closest<HTMLElement>(
    ".set-folder",
  )!;

describe("a folder's Advanced", () => {
  it("counts the check command and pull requests without asking, never the target branch", () => {
    const base = { checkCommand: null, openPrsUnasked: false, defaultBranch: "dev" };
    expect(folderChanged(base)).toBe(0);
    expect(folderChanged({ ...base, checkCommand: "pnpm test" })).toBe(1);
    expect(folderChanged({ ...base, checkCommand: "pnpm test", openPrsUnasked: true })).toBe(2);
  });

  it("is closed, says how much was changed, and holds the three settings", async () => {
    const user = userEvent.setup();
    renderApp("/settings/workspaces", polvera);
    const book = await card("book");
    expect(within(book).queryByTestId("check-command")).toBeNull();
    expect(within(book).queryByRole("switch")).toBeNull();
    await user.click(within(book).getByRole("button", { name: "Advanced · 1 changed" }));
    expect(within(book).getByTestId("check-command")).toHaveTextContent(
      "Checks before merging: pnpm turbo run typecheck test",
    );
    expect(within(book).getByTestId("target-branch")).toBeInTheDocument();
    expect(
      within(book).getByRole("switch", { name: `${PRS_UNASKED_LABEL} for book` }),
    ).toHaveAttribute("aria-checked", "false");
    const notes = await card("zine-notes");
    expect(within(notes).getByRole("button", { name: "Advanced · nothing changed" })).toBeInTheDocument();
  });

  it("asks before pull requests go out without asking; Cancel leaves it off", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/workspaces", polvera);
    const book = await card("book");
    await user.click(within(book).getByRole("button", { name: /^Advanced/ }));
    const toggle = within(book).getByRole("switch", { name: `${PRS_UNASKED_LABEL} for book` });
    const stored = () =>
      server.db.table<{ id: string; openPrsUnasked?: boolean }>(T.workspaces).get(WORKSPACE.polBook)!
        .openPrsUnasked ?? false;

    await user.click(toggle);
    let dialog = await screen.findByRole("dialog", { name: /without asking/ });
    // A consent surface: plain, no face.
    expect(dialog.querySelector(".polvo-agent-avatar, .polvo-character")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(stored()).toBe(false);

    await user.click(toggle);
    dialog = await screen.findByRole("dialog", { name: /without asking/ });
    await user.click(within(dialog).getByRole("button", { name: "Turn it on" }));
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(stored()).toBe(true);
    // Named on the row, so it is never on and out of sight; and counted.
    expect(within(book).getByText("Opens pull requests without asking")).toBeInTheDocument();
    expect(within(book).getByRole("button", { name: "Advanced · 2 changed" })).toBeInTheDocument();

    // Off never asks.
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stored()).toBe(false);
    expect(within(book).queryByText("Opens pull requests without asking")).toBeNull();
  });

  it("the row says it while the disclosure is closed", async () => {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    server.db.table<{ id: string; openPrsUnasked?: boolean }>(T.workspaces).update(WORKSPACE.polBook, {
      openPrsUnasked: true,
    });
    mountApp("/settings/workspaces");
    const book = await card("book");
    expect(await within(book).findByText("Opens pull requests without asking")).toBeInTheDocument();
    expect(within(book).queryByRole("switch")).toBeNull();
  });
});
