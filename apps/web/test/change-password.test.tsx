// Settings › Your account › Change password: the current password and a new one (8 characters or
// more, as in setup). On the mock the demo's owner has no stored password, so the first change
// takes any current password and keeps the new one; from then on the current one is checked.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

const change = (server: MockServer, body: unknown) =>
  server.fetch("/api/account/password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const signIn = (server: MockServer, password: string) =>
  server.fetch("/api/auth/sign-in", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "sam@example.com", password }),
  });

describe("change password: the mock speaks the contract", () => {
  it("keeps the new password, then checks the current one", async () => {
    const server = startMockServer();
    expect((await change(server, { currentPassword: "anything", newPassword: "first password" })).status).toBe(204);
    const wrong = await change(server, { currentPassword: "not it", newPassword: "second password" });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({
      error: { code: "forbidden", message: "That password isn't right.", details: { reason: "password" } },
    });
    expect((await change(server, { currentPassword: "first password", newPassword: "second password" })).status).toBe(204);
    expect((await signIn(server, "first password")).status).toBe(401);
    expect((await signIn(server, "second password")).status).toBe(200);
  });

  it("refuses a new password under 8 characters, and anyone signed out", async () => {
    const server = startMockServer();
    const short = await change(server, { currentPassword: "anything", newPassword: "short12" });
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ error: { code: "validation_error" } });
    // Over BetterAuth's 128: refused as the request's fault, not as a server error.
    const long = await change(server, { currentPassword: "anything", newPassword: "x".repeat(129) });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ error: { code: "validation_error" } });
    await server.fetch("/api/auth/sign-out", { method: "POST" });
    expect((await change(server, { currentPassword: "anything", newPassword: "long enough" })).status).toBe(401);
  });
});

describe("change password: the screen", () => {
  async function openForm() {
    const user = userEvent.setup();
    const app = renderApp("/settings/account", polvera);
    await user.click(await screen.findByRole("button", { name: /^Change password/ }));
    const sheet = await screen.findByRole("dialog", { name: "Change password" });
    // A password form: no face on it.
    expect(sheet.querySelector(".polvo-agent-avatar, .polvo-character, .polvera")).toBeNull();
    return {
      user,
      sheet,
      current: within(sheet).getByLabelText("Current password"),
      next: within(sheet).getByLabelText("New password"),
      save: within(sheet).getByRole("button", { name: "Change password" }),
      ...app,
    };
  }
  const toasts = () => within(screen.getByRole("status", { name: "Notifications" }));

  it("changes it, confirms, and stays signed in on this page", async () => {
    const { user, current, next, save, server, router } = await openForm();
    await user.type(current, "anything");
    await user.type(next, "a brand new one");
    await user.click(save);
    expect(await toasts().findByText("Password changed. Other devices are signed out.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Change password" })).toBeNull());
    expect(router.state.location.pathname).toBe("/settings/account");
    expect((await signIn(server, "a brand new one")).status).toBe(200);
  });

  it("says a wrong current password under that field, and keeps the form open", async () => {
    const server = startMockServer();
    expect((await change(server, { currentPassword: "anything", newPassword: "the real one" })).status).toBe(204);
    const user = userEvent.setup();
    setActiveSpaceId(SPACE.polvera);
    mountApp("/settings/account");
    await user.click(await screen.findByRole("button", { name: /^Change password/ }));
    const sheet = await screen.findByRole("dialog", { name: "Change password" });
    const current = within(sheet).getByLabelText("Current password");
    await user.type(current, "not the real one");
    await user.type(within(sheet).getByLabelText("New password"), "another new one");
    await user.click(within(sheet).getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(current).toHaveAccessibleDescription(/That password isn't right\./));
    expect(screen.getByRole("dialog", { name: "Change password" })).toBeInTheDocument();
    expect((await signIn(server, "the real one")).status).toBe(200);
  });

  it("asks for 8 characters or more before sending anything", async () => {
    const { user, current, next, save, server } = await openForm();
    await user.type(current, "anything");
    await user.type(next, "short");
    await user.click(save);
    expect(next).toHaveAccessibleDescription(/Use at least 8 characters: 3 more to go\./);
    // Nothing was sent: the demo still takes any password.
    expect((await signIn(server, "whatever it is")).status).toBe(200);
    await user.type(next, "er now");
    await waitFor(() => expect(next).not.toHaveAccessibleDescription(/more to go/));
  });

  it("takes a new password of 128 characters at most; the current one keeps the wider limit", async () => {
    const { current, next } = await openForm();
    expect(next).toHaveProperty("maxLength", 128);
    expect(current).toHaveProperty("maxLength", 200);
  });

  it("asks for the current password when it is empty", async () => {
    const { user, current, next, save } = await openForm();
    await user.type(next, "a brand new one");
    await user.click(save);
    expect(current).toHaveAccessibleDescription(/Type the password you use now\./);
  });
});
