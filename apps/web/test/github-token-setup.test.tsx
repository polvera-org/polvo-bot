import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import {
  BRANCH_PROTECTION,
  TOKEN_NEVER,
  TOKEN_PERMISSIONS,
} from "../src/routes/settings/GithubConnection";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

describe("github settings: the token's permissions (design 4.5)", () => {
  it("lists the six repository permissions, the organization's Projects, and what never to give", () => {
    expect(TOKEN_PERMISSIONS.map((p) => `${p.name}: ${p.access}`)).toEqual([
      "Metadata: Read-only",
      "Contents: Read and write",
      "Pull requests: Read and write",
      "Issues: Read and write",
      "Commit statuses: Read-only",
      "Actions: Read and write",
      "Projects (Organization permissions): Read and write",
    ]);
    expect(TOKEN_NEVER).toMatch(/no account permissions/);
    expect(TOKEN_NEVER).toMatch(/Workflows/);
    expect(TOKEN_NEVER).toMatch(/Administration/);
  });

  it("shows the list, selected repositories, an expiry and branch protection when setting up", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Not connected" }));
    const section = await screen.findByRole("region", { name: "Connect a bot account" });
    const perms = within(section).getByRole("list", { name: "Permissions to set" });
    for (const name of ["Commit statuses", "Actions", "Pull requests", "Projects (Organization permissions)"])
      expect(within(perms).getByText(name)).toBeInTheDocument();
    expect(within(section).getByText(/Only select repositories/)).toBeInTheDocument();
    expect(within(section).getByText(/Set an expiry/)).toBeInTheDocument();
    expect(within(section).getByText(TOKEN_NEVER)).toBeInTheDocument();
    expect(within(section).getByText(BRANCH_PROTECTION)).toBeInTheDocument();
  });

  it("keeps the branch-protection sentence once connected", async () => {
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    expect(await screen.findByText(BRANCH_PROTECTION)).toBeInTheDocument();
  });
});
