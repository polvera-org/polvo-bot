// After too many wrong passwords the API locks the account for up to 15 minutes, on every
// address, and says so ("Too many wrong passwords for this account. Try again in 14 minutes.").
// The screens that send a password show that sentence as it came, not a generic failure.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, startMockServer } from "./helpers";

const LOCKED = "Too many wrong passwords for this account. Try again in 14 minutes.";

/** The API's answer while the account is locked, on `path` only. */
function lockOn(server: MockServer, path: string): void {
  const real = server.fetch;
  server.fetch = (url, init) =>
    new URL(String(url), "http://polvo.test").pathname === path
      ? Promise.resolve(
          new Response(JSON.stringify({ error: { code: "rate_limited", message: LOCKED } }), {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "840" },
          }),
        )
      : real(url, init);
}

const path = (router: { state: { location: { pathname: string } } }) => router.state.location.pathname;

describe("the account lock, on the screens that send a password", () => {
  it("sign-in says the account is locked and when to try again", async () => {
    const server = startMockServer();
    await server.fetch("/api/auth/sign-out", { method: "POST" });
    lockOn(server, "/api/auth/sign-in");
    const user = userEvent.setup();
    const { router } = mountApp("/");
    await waitFor(() => expect(path(router)).toBe("/sign-in"), { timeout: 3000 });
    await user.type(await screen.findByLabelText("Email"), "sam@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse{Enter}");
    expect(await screen.findByText(LOCKED)).toBeInTheDocument();
    expect(screen.queryByText("That email and password don't match.")).toBeNull();
    expect(screen.queryByText("Couldn't reach polvo.")).toBeNull();
    expect(path(router)).toBe("/sign-in");
  });

  it("change password says the account is locked, not that the password is wrong", async () => {
    const server = startMockServer();
    lockOn(server, "/api/account/password");
    setActiveSpaceId(SPACE.polvera);
    const user = userEvent.setup();
    mountApp("/settings/account");
    await user.click(await screen.findByRole("button", { name: /^Change password/ }));
    const sheet = await screen.findByRole("dialog", { name: "Change password" });
    const current = within(sheet).getByLabelText("Current password");
    await user.type(current, "the real one");
    await user.type(within(sheet).getByLabelText("New password"), "another new one");
    await user.click(within(sheet).getByRole("button", { name: "Change password" }));
    expect(await within(sheet).findByText(LOCKED)).toBeInTheDocument();
    expect(current).not.toHaveAccessibleDescription(/That password isn't right/);
  });
});
