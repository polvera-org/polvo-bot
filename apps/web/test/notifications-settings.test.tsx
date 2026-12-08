// Settings › Notifications on the mock: turning this device on and off, the switches, the device
// list, the test, the iPhone "Home Screen first" hint, and a notification's `?space=` link. The
// browser's own permission prompt and service worker are not in jsdom; the demo pretends this
// device's subscription (`lib/push.ts`), which is what is exercised here.
import { pushStateSchema } from "@polvo/shared";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { MockServer } from "../src/mock";
import { SPACE } from "../src/mock/fixtures/ids";
import { MOCK_VAPID_PUBLIC_KEY } from "../src/mock/domains/push";
import { getActiveSpaceId } from "../src/state/activeSpace";
import { DEVICE_WORDS, deviceLine, deviceState, testResult } from "../src/routes/settings/notificationWords";
import type { PushEnv } from "../src/lib/push";
import { mountApp, renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };

const pushState = async (server: MockServer) =>
  pushStateSchema.parse(await (await server.fetch("/api/push", { headers: { "content-type": "application/json" } })).json());

const env = (over: Partial<PushEnv> = {}): PushEnv => ({
  supported: true,
  permission: "default",
  ios: false,
  standalone: false,
  needsInstall: false,
  ...over,
});

describe("notification words", () => {
  it("picks the device's state, server first, then install, support, permission", () => {
    expect(deviceState({ env: env(), available: false, subscribed: true })).toBe("server-off");
    expect(deviceState({ env: env({ ios: true, needsInstall: true }), available: true, subscribed: false })).toBe(
      "install-first",
    );
    expect(deviceState({ env: env({ supported: false, permission: "unsupported" }), available: true, subscribed: false })).toBe(
      "unsupported",
    );
    expect(deviceState({ env: env({ permission: "denied" }), available: true, subscribed: true })).toBe("blocked");
    expect(deviceState({ env: env({ permission: "granted" }), available: true, subscribed: true })).toBe("on");
    // Subscribed on the server, but the browser no longer allows it: off.
    expect(deviceState({ env: env({ permission: "default" }), available: true, subscribed: true })).toBe("off");
  });

  it("says plainly what to do when the server has no keys", () => {
    expect(DEVICE_WORDS["server-off"].line).toMatch(/POLVO_VAPID_PUBLIC_KEY/);
    expect(DEVICE_WORDS["install-first"].label).toBe("Add Polvo to your Home Screen first");
  });

  it("counts a test in words", () => {
    expect(testResult({ sent: 2, removed: 0, failed: 0 })).toMatchObject({ title: "Sent to 2 devices", ok: true });
    expect(testResult({ sent: 1, removed: 1, failed: 0 }).description).toBe("1 device was gone and removed.");
    expect(testResult({ sent: 0, removed: 0, failed: 1 })).toMatchObject({ title: "The test didn't go out", ok: false });
    expect(testResult({ sent: 0, removed: 0, failed: 0 }).title).toBe("No devices to send to");
  });

  it("dates a device", () => {
    const now = Date.parse("2026-11-10T12:00:00Z");
    expect(deviceLine({ createdAt: "2026-11-01T10:00:00Z", lastSentAt: null }, now)).toMatch(/^Added .+\. Nothing sent yet\.$/);
    expect(deviceLine({ createdAt: "2026-11-01T10:00:00Z", lastSentAt: "2026-11-10T11:55:00Z" }, now)).toMatch(/Last one 5 min ago\.$/);
  });

  it("the demo's public key is a well-formed P-256 key", () => {
    expect(MOCK_VAPID_PUBLIC_KEY).toMatch(/^B[A-Za-z0-9_-]{86}$/);
  });
});

describe("Settings › Notifications", () => {
  it("is reached from the settings home", async () => {
    renderApp("/settings", polvera);
    // The row on the page: on a wide screen the settings sidebar beside it has one too.
    const stage = await screen.findByRole("main", {}, { timeout: 3000 });
    const link = await within(stage).findByRole("link", { name: /Notifications/ });
    expect(link).toHaveAttribute("href", "/settings/notifications");
  });

  it("turns this device on, lists it, sends a test, and turns it off again", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/notifications", polvera);
    expect(await screen.findByRole("heading", { name: "Notifications" })).toBeInTheDocument();
    expect(await screen.findByText("Off")).toBeInTheDocument();
    expect(screen.getByText(/No device gets notifications yet/)).toBeInTheDocument();

    const on = screen.getByRole("button", { name: "Turn on notifications" });
    await waitFor(() => expect(on).toBeEnabled());
    await user.click(on);
    expect(await screen.findByText("Notifications are on for this device")).toBeInTheDocument();
    expect(await screen.findByText("On")).toBeInTheDocument();
    expect(await screen.findByText("This device", { selector: ".polvo-status, .polvo-status *" })).toBeInTheDocument();
    expect((await pushState(server)).devices).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Send a test" }));
    expect(await screen.findByText("Sent to 1 device")).toBeInTheDocument();
    await waitFor(async () => expect((await pushState(server)).devices[0]!.lastSentAt).not.toBeNull());

    await user.click(screen.getByRole("button", { name: "Turn off for this device" }));
    expect(await screen.findByText("Notifications are off for this device")).toBeInTheDocument();
    await waitFor(async () => expect((await pushState(server)).devices).toHaveLength(0));
    expect(await screen.findByRole("button", { name: "Turn on notifications" })).toBeInTheDocument();
  });

  it("the switches save at once", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/notifications", polvera);
    const runs = await screen.findByRole("switch", { name: "A task is done or failed" });
    expect(runs).toHaveAttribute("aria-checked", "true");
    await user.click(runs);
    await waitFor(() => expect(runs).toHaveAttribute("aria-checked", "false"));
    await waitFor(async () => expect((await pushState(server)).prefs).toEqual({ approvals: true, runs: false }));
    expect(screen.getByRole("switch", { name: "Something needs your OK" })).toHaveAttribute("aria-checked", "true");
  });

  it("removes another device from the list", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/notifications", polvera);
    await server.fetch("/api/push/subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://web.push.apple.com/elsewhere",
        keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
        label: "iPhone, Safari",
      }),
    });
    // A reload, so the list is read after the other device was added.
    cleanup();
    mountApp("/settings/notifications");
    const remove = await screen.findByRole("button", { name: "Remove iPhone, Safari" });
    await user.click(remove);
    expect(await screen.findByText("iPhone, Safari won't get notifications any more")).toBeInTheDocument();
    await waitFor(async () => expect((await pushState(server)).devices).toHaveLength(0));
  });

  it("on an iPhone in a Safari tab, asks for the Home Screen first and offers no button", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    );
    try {
      renderApp("/settings/notifications", polvera);
      expect(await screen.findByText("Add Polvo to your Home Screen first")).toBeInTheDocument();
      expect(screen.getByRole("list", { name: "Add Polvo to your Home Screen" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Turn on notifications" })).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("has no face on it: asking for permission is consent", async () => {
    const { container } = renderApp("/settings/notifications", polvera);
    await screen.findByRole("button", { name: "Turn on notifications" });
    const main = container.querySelector("main") ?? container;
    expect(main.querySelectorAll(".polvo-agent-avatar, .polvo-character, .polvo-polvera")).toHaveLength(0);
  });
});

describe("a notification's link", () => {
  it("opens in the space it names, then drops the parameter", async () => {
    const { router } = renderApp(`/settings?space=${SPACE.mavu}`, polvera);
    await waitFor(() => expect(getActiveSpaceId()).toBe(SPACE.mavu));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(router.state.location.pathname).toBe("/settings");
  });

  it("ignores a space that is not yours", async () => {
    const { router } = renderApp("/settings?space=00000000-0000-4000-8000-000000000000", polvera);
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(getActiveSpaceId()).toBe(SPACE.polvera);
  });
});
