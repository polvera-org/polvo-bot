// The two hard deletes, each the last row of its page (Settings › Advanced: this space; Settings ›
// Your account: the account): behind the phrase
// `sudo delete <space name>` and the password. On the mock (the demo's owner has no stored
// password, so any password passes there, as with sign-in).
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { whatGoes } from "../src/routes/settings/DangerZone";
import { renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

const del = (server: ReturnType<typeof startMockServer>, path: string, body: unknown) =>
  server.fetch(`/api${path}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("danger zone: what the dialog lists", () => {
  it("names the space, and for the account every space and the account itself", () => {
    const space = whatGoes("space", { name: "Acme" }, 2);
    expect(space.join("\n")).toMatch(/chat and message in Acme/);
    expect(space.join("\n")).toMatch(/page, which goes offline in Acme/);
    expect(space.join("\n")).toMatch(/saved key and login in Acme/);
    const account = whatGoes("account", { name: "Acme" }, 3);
    expect(account[0]).toMatch(/Your account and your password/);
    expect(account[1]).toBe("All 3 of your spaces, and all that is in them");
    expect(whatGoes("account", { name: "Acme" }, 1)[1]).toBe("Your space, Acme, and all that is in it");
  });
});

describe("danger zone: the mock speaks the delete contract", () => {
  it("refuses a phrase that does not match, deletes on the exact one", async () => {
    const server = startMockServer();
    const wrong = await del(server, `/spaces/${SPACE.cobu}`, { confirm: "sudo delete cobu", password: "x" });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: { code: "validation_error", details: { reason: "phrase" } } });
    const ok = await del(server, `/spaces/${SPACE.cobu}`, { confirm: " sudo delete COBU ", password: "x" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ leftovers: [] });
    const spaces = (await (await server.fetch("/api/spaces")).json()) as { items: { id: string }[] };
    expect(spaces.items.map((s) => s.id)).not.toContain(SPACE.cobu);
  });

  it("deleting the account puts the install back to first-run setup", async () => {
    const server = startMockServer();
    const ok = await del(server, "/account", { confirm: "sudo delete polvera", password: "x", spaceId: SPACE.polvera });
    expect(ok.status).toBe(200);
    expect((await server.fetch("/api/me")).status).toBe(401);
    expect(await (await server.fetch("/api/setup")).json()).toMatchObject({ needed: true });
    expect(((await (await server.fetch("/api/spaces")).json()) as { items: unknown[] }).items).toEqual([]);
  });
});

describe("danger zone: the screens", () => {
  it("delete this space: the button stays off until the phrase matches exactly", async () => {
    const user = userEvent.setup();
    const { router, server } = renderApp("/settings/advanced", polvera);
    expect(await screen.findByText("Cannot be undone")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /Delete this space/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete polvera for good?");
    // Focus goes to the phrase, so the permanence must be in the dialog's description.
    expect(dialog).toHaveAccessibleDescription(/cannot be undone.*hard deleted/);
    expect(dialog).toHaveTextContent("sudo delete polvera");
    // A consent surface: serious and plain. The flame edge, and no mascot anywhere in it.
    expect(dialog).toHaveClass("set-danger", "polvo-dialog__panel--danger");
    expect(dialog.querySelector(".polvo-agent-avatar, .polvo-character, .polvera")).toBeNull();

    const go = within(dialog).getByRole("button", { name: "Delete this space for good" });
    expect(go.className).toMatch(/polvo-button--danger/);
    const phrase = within(dialog).getByLabelText("Type the phrase");
    const password = within(dialog).getByLabelText("Your password");
    expect(go).toBeDisabled();
    await user.type(password, "correct horse");
    expect(go).toBeDisabled();
    await user.type(phrase, "sudo delete Polvera");
    expect(go).toBeDisabled();
    await user.clear(phrase);
    await user.type(phrase, "sudo delete polvera");
    expect(go).toBeEnabled();

    await user.click(go);
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    const spaces = (await (await server.fetch("/api/spaces")).json()) as { items: { id: string }[] };
    expect(spaces.items.map((s) => s.id)).not.toContain(SPACE.polvera);
  });

  it("delete account: needs the phrase too, then first-run setup opens", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/account", polvera);
    await user.click(await screen.findByRole("button", { name: /Delete account/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete your account for good?");
    expect(dialog).toHaveTextContent(/Your account and your password/);
    const go = within(dialog).getByRole("button", { name: "Delete my account for good" });
    await user.type(within(dialog).getByLabelText("Your password"), "correct horse");
    expect(go).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Type the phrase"), "sudo delete polvera");
    expect(go).toBeEnabled();
    await user.click(go);
    await waitFor(() => expect(router.state.location.pathname).toBe("/welcome"));
  });

  it("the only space can go too: the app then asks for a new one", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/advanced", polvera);
    for (const [id, name] of [
      [SPACE.cobu, "COBU"],
      [SPACE.mavu, "Mavu"],
    ] as const)
      expect((await del(server, `/spaces/${id}`, { confirm: `sudo delete ${name}`, password: "x" })).status).toBe(200);
    await user.click(await screen.findByRole("button", { name: /Delete this space/ }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveTextContent(/only space/));
    await user.type(within(dialog).getByLabelText("Type the phrase"), "sudo delete polvera");
    await user.type(within(dialog).getByLabelText("Your password"), "x");
    await user.click(within(dialog).getByRole("button", { name: "Delete this space for good" }));
    expect(await screen.findByText("Create your first space")).toBeInTheDocument();
  });

  it("cancel deletes nothing", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/advanced", polvera);
    await user.click(await screen.findByRole("button", { name: /Delete this space/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const spaces = (await (await server.fetch("/api/spaces")).json()) as { items: { id: string }[] };
    expect(spaces.items.map((s) => s.id)).toContain(SPACE.polvera);
  });
});
