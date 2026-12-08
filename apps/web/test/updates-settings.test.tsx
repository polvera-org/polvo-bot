// Settings › Updates on the mock (design docs/plans/prerelease-channel.design.md, section 7): each
// state of section 7.4, the hidden pre-releases and their warning, both confirm dialogs, and the
// command an install without the helper runs instead.
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { staleMinutes, type UpdateInfo } from "../src/api";
import { SPACE } from "../src/mock/fixtures/ids";
import { MOCK_BUILDS, MOCK_NEWEST, MOCK_RELEASE, setUpdatesMock } from "../src/mock/domains/updates";
import { PRERELEASE_WARNING, STEP_WORDS, channelWords, shortVersion, versionLine } from "../src/routes/settings/UpdatesSettings";
import { renderApp } from "./helpers";

const reloads = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/lib/update", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/update")>()),
  hardReload: () => {
    reloads.count += 1;
    return Promise.resolve();
  },
}));

const polvera = { spaceId: SPACE.polvera };
const open = () => renderApp("/settings/updates", polvera);
const heading = () => screen.findByRole("heading", { level: 1, name: "Updates" });
const showPre = () => screen.findByRole("checkbox", { name: "Show pre-releases" });

beforeEach(() => {
  setUpdatesMock("available");
  reloads.count = 0;
});
afterEach(() => setUpdatesMock("available"));

describe("update words", () => {
  it("shortens a pre-release version and names the channel", () => {
    expect(shortVersion("0.5.0-pre.1287.g3f2a9c1b7d04")).toBe("0.5.0-pre.1287");
    expect(shortVersion("0.5.0-rc.1")).toBe("0.5.0-rc.1");
    expect(versionLine({ version: "0.5.0-pre.1287.g3f2a9c1b7d04", build: "3f2a9c1b7d04", channel: "prerelease", branch: "v0.5.0" })).toBe(
      "0.5.0-pre.1287 (3f2a9c1)",
    );
    expect(versionLine({ version: "0.4.0", build: null, channel: "release", branch: null })).toBe("0.4.0");
    expect(channelWords({ version: "0.4.0", build: null, channel: "release", branch: null })).toBe("Official releases");
    expect(channelWords({ version: "x", build: null, channel: "prerelease", branch: "v0.5.0" })).toBe("Pre-release of v0.5.0");
  });

  it("says every step in plain words", () => {
    expect(STEP_WORDS.backup).toBe("Taking a backup");
    expect(STEP_WORDS.verify).toBe("Checking the walls");
    expect(STEP_WORDS.rollback).toBe("Going back");
  });
});

describe("Settings › Updates", () => {
  it("is reached from About's version", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/about", polvera);
    await user.click(await screen.findByRole("link", { name: /^Version/ }));
    expect(router.state.location.pathname).toBe("/settings/updates");
    expect(await heading()).toBeInTheDocument();
  });

  it("shows skeleton rows while it checks", async () => {
    setUpdatesMock("checking");
    open();
    expect(await heading()).toBeInTheDocument();
    expect(await screen.findByText("Checking for updates")).toBeInTheDocument();
  });

  it("offers the newest official release and keeps pre-releases hidden", async () => {
    open();
    const update = await screen.findByRole("button", { name: `Update to ${MOCK_NEWEST}` });
    expect(update).toBeEnabled();
    expect(update).toHaveClass("polvo-button--primary");
    expect(screen.getByText(MOCK_RELEASE)).toBeInTheDocument();
    expect(screen.getByText("Official releases", { selector: ".polvo-nav-row__description, .polvo-nav-row__description *" })).toBeInTheDocument();
    expect(await showPre()).not.toBeChecked();
    expect(screen.queryByText(PRERELEASE_WARNING)).toBeNull();
    expect(screen.queryByRole("button", { name: "Update to this build" })).toBeNull();
  });

  it("says when this install has the newest release, with no button", async () => {
    setUpdatesMock("up_to_date");
    open();
    expect(await screen.findByText("You have the newest release")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Update to/ })).toBeNull();
  });

  it("says when GitHub cannot be reached", async () => {
    setUpdatesMock("unreachable");
    const user = userEvent.setup();
    open();
    expect(await screen.findByText("Cannot reach GitHub right now")).toBeInTheDocument();
    await user.click(await showPre());
    await waitFor(() => expect(screen.getAllByText("Cannot reach GitHub right now")).toHaveLength(2));
  });

  it("reveals the warning, the branches and the newest build behind Show pre-releases", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await showPre());
    const warning = await screen.findByText(PRERELEASE_WARNING);
    expect(warning).toHaveTextContent(
      "Pre-releases contain in-flight features that are guaranteed to introduce more bugs to your experience. Stick to the official releases if you want the most stable version of Polvo.",
    );
    expect(screen.getByText("Pre-releases are for testing")).toBeInTheDocument();
    const branch = await screen.findByRole("combobox", { name: /Version branch/ });
    expect(branch).toHaveTextContent("v0.5.0");
    expect(screen.getByText(shortVersion(MOCK_BUILDS.newest))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "3f2a9c1" })).toHaveAttribute(
      "href",
      "https://github.com/polvera-org/polvo-bot/commit/3f2a9c1b7d04",
    );
    expect(screen.getByRole("button", { name: "Update to this build" })).toBeEnabled();

    expect(screen.getByText("Built")).toBeInTheDocument();

    // Another branch, another newest build; its date did not parse, so no "Built" row.
    await user.click(branch);
    await user.click(await screen.findByRole("option", { name: "v0.4.1" }));
    expect(await screen.findByText(shortVersion(MOCK_BUILDS.patch))).toBeInTheDocument();
    expect(screen.queryByText("Built")).toBeNull();
    expect(screen.queryByText(/NaN/)).toBeNull();

    // Unticked, it all goes away.
    await user.click(await showPre());
    expect(screen.queryByText(PRERELEASE_WARNING)).toBeNull();
  });

  it("starts with pre-releases shown on a pre-release install, on its own branch", async () => {
    setUpdatesMock("prerelease");
    open();
    expect(await screen.findByText("Pre-release of v0.5.0")).toBeInTheDocument();
    expect(await showPre()).toBeChecked();
    expect(await screen.findByText(PRERELEASE_WARNING)).toBeInTheDocument();
    expect(await screen.findByRole("combobox", { name: /Version branch/ })).toHaveTextContent("v0.5.0");
    expect(screen.getByText(versionLine({ version: MOCK_BUILDS.older, build: "8d1e5a0c2b97", channel: "prerelease", branch: "v0.5.0" }))).toBeInTheDocument();
    // The official release is older than this build: no button, and why.
    expect(screen.getByText(/The official releases catch up with it at 0.5.0/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Update to ${MOCK_NEWEST}` })).toBeNull();
  });

  it("does not offer a build older than what runs", async () => {
    setUpdatesMock("prerelease");
    const user = userEvent.setup();
    open();
    const branch = await screen.findByRole("combobox", { name: /Version branch/ });
    await user.click(branch);
    await user.click(await screen.findByRole("option", { name: "v0.4.1" }));
    expect(await screen.findByText(/older than the version this install runs/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update to this build" })).toBeDisabled();
  });

  it("updates to the release after the confirm, then shows the steps", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: `Update to ${MOCK_NEWEST}` }));
    const dialog = await screen.findByRole("dialog", { name: `Update Polvo to ${MOCK_NEWEST}?` });
    expect(dialog).toHaveTextContent(
      `Polvo takes a backup, installs ${MOCK_NEWEST} and restarts. It goes back to ${MOCK_RELEASE} by itself if the new version fails its checks. The update changes the database, and that cannot be undone: going back later means restoring the backup, and losing what changed since.`,
    );
    await user.click(within(dialog).getByRole("button", { name: "Update" }));
    expect(await screen.findByText(/^Updating: /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Update to ${MOCK_NEWEST}` })).toBeDisabled();
  });

  it("asks before a pre-release, in flame, with the frozen words", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await showPre());
    await user.click(await screen.findByRole("button", { name: "Update to this build" }));
    const dialog = await screen.findByRole("dialog", { name: "Install a pre-release?" });
    expect(dialog).toHaveTextContent(
      "This installs 0.5.0-pre.1287 (commit 3f2a9c1) from v0.5.0. Polvo takes a backup first and goes back by itself if the build fails its checks. Database changes cannot be undone: to return to an official release before 0.5.0 ships, you restore that backup on the server (sudo polvo restore --force <file>) and lose what changed since.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Install pre-release" }));
    expect(await screen.findByText(/^Updating: /)).toBeInTheDocument();
  });

  it("gives the command instead of the buttons without the server's helper", async () => {
    setUpdatesMock("no_helper");
    const user = userEvent.setup();
    open();
    const commands = await screen.findAllByText("Updating from the app needs a server install. Run this on the server.");
    expect(commands).toHaveLength(1);
    expect(screen.getByText("sudo polvo upgrade")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Update to/ })).toBeNull();
    await user.click(await showPre());
    expect(await screen.findByText("sudo polvo upgrade --branch v0.5.0 --sha 3f2a9c1b7d04")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Update to this build" })).toBeNull();
  });

  it("shows an update under way in plain words", async () => {
    setUpdatesMock("updating");
    open();
    expect(await screen.findByText("Updating: Downloading")).toBeInTheDocument();
    expect(screen.getByText("Downloading the new version.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Update to ${MOCK_NEWEST}` })).toBeDisabled();
  });

  it("says what it updated to, and the backup", async () => {
    setUpdatesMock("succeeded");
    open();
    expect(await screen.findByText(`Updated to ${MOCK_NEWEST}. The backup from before is pre-upgrade-0.4.0-to-0.4.1-20261207T101500Z.tar.`)).toBeInTheDocument();
    expect(screen.queryByText(/signature was not checked/)).toBeNull();
  });

  it("says when the build's signature was not checked", async () => {
    setUpdatesMock("not_verified");
    open();
    expect(
      await screen.findByText("The build's signature was not checked on the server (install the GitHub CLI 2.49 or newer)."),
    ).toBeInTheDocument();
  });

  it("says a failed update did not start, with its log on demand", async () => {
    setUpdatesMock("failed");
    const user = userEvent.setup();
    open();
    expect(await screen.findByText(`The update did not start. Still on ${MOCK_RELEASE}.`)).toBeInTheDocument();
    expect(screen.getByText(/could not be downloaded/)).toBeInTheDocument();
    expect(screen.queryByText(/Could not resolve host/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show the log" }));
    expect(await screen.findByText(/Could not resolve host/)).toBeInTheDocument();
  });

  it("says a build that failed its checks was rolled back, and where the backup is", async () => {
    setUpdatesMock("rolled_back");
    open();
    expect(
      await screen.findByText(`${shortVersion(MOCK_BUILDS.newest)} failed its checks, so Polvo went back to ${MOCK_RELEASE}.`),
    ).toBeInTheDocument();
    expect(screen.getByText(/Database changes it made stay; the backup from before is pre-upgrade-0\.4\.0-to-/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show the log" })).toBeInTheDocument();
  });

  it("shows the server's reason for a refused update, one it could not even read too", async () => {
    setUpdatesMock("refused");
    open();
    expect(await screen.findByText("That build is older than the installed version. Polvo only moves forward.")).toBeInTheDocument();
    setUpdatesMock("refused_unread");
    cleanup();
    open();
    expect(
      await screen.findByText("The update request was refused: it is not one this server accepts. Nothing was changed."),
    ).toBeInTheDocument();
  });

  it("names the helper to check when the server has not taken the request after a while", async () => {
    setUpdatesMock("stuck");
    open();
    expect(await screen.findByText("Updating: Getting ready")).toBeInTheDocument();
    expect(screen.getByText(/The server has not started the update after 5 minutes\./)).toBeInTheDocument();
    expect(screen.getByText("sudo systemctl status polvo-update.path")).toBeInTheDocument();
  });

  it("says when a running update has not moved past the helper's hour, and stops asking", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setUpdatesMock("stale");
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
      open();
      expect(await screen.findByText("Updating: Downloading")).toBeInTheDocument();
      expect(screen.getByText(/The update has not moved for 75 minutes\./)).toBeInTheDocument();
      expect(screen.getByText("sudo systemctl status polvo-update.service")).toBeInTheDocument();
      // Not the waiting request's hint: there is no request here.
      expect(screen.queryByText(/has not started the update/)).toBeNull();
      // A new update would race the dead one on the host: still refused.
      expect(screen.getByRole("button", { name: `Update to ${MOCK_NEWEST}` })).toBeDisabled();

      // The server moves on (updated another way); the page does not poll for it...
      setUpdatesMock("succeeded");
      await vi.advanceTimersByTimeAsync(12_000);
      expect(reloads.count).toBe(0);
      expect(screen.getByText(/The update has not moved for 75 minutes\./)).toBeInTheDocument();
      // ...but "Check again" still asks, and sees the new version.
      await user.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(reloads.count).toBe(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts a running status as stale only past the hour, and never a waiting request", () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    const info = (updatedAt: string, request: { since: string } | null = null): UpdateInfo =>
      ({
        running: { version: "0.4.0", build: null, channel: "release", branch: null },
        helper: "available",
        release: null,
        job: {
          schema: 1,
          id: null,
          kind: "release",
          state: "running",
          step: "pull",
          from: "0.4.0",
          to: "0.4.1",
          branch: null,
          sha: null,
          backup: null,
          verified: null,
          message: null,
          log: [],
          exitCode: null,
          startedAt: updatedAt,
          updatedAt,
          finishedAt: null,
        },
        request,
        checkedAt: "2026-12-07T12:00:00Z",
      });
    expect(staleMinutes(info("2026-12-07T11:01:00Z"), now)).toBeNull();
    expect(staleMinutes(info("2026-12-07T11:00:00Z"), now)).toBe(60);
    expect(staleMinutes(info("2026-12-07T10:00:00Z"), now)).toBe(120);
    expect(staleMinutes(info("not a date"), now)).toBeNull();
    expect(staleMinutes(info("2026-12-07T10:00:00Z", { since: "2026-12-07T10:00:00Z" }), now)).toBeNull();
    const old = info("2026-12-07T10:00:00Z");
    expect(staleMinutes({ ...old, job: { ...old.job!, state: "failed" } }, now)).toBeNull();
    expect(staleMinutes(undefined, now)).toBeNull();
  });

  it("drops a failed update's banner once the install runs another version", async () => {
    setUpdatesMock("failed_then_upgraded");
    open();
    expect(await screen.findByText("You have the newest release")).toBeInTheDocument();
    expect(screen.queryByText(/The update did not start/)).toBeNull();
    expect(screen.queryByText(/could not be downloaded/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show the log" })).toBeNull();
  });

  it("does not name the helper while a fresh request waits", async () => {
    setUpdatesMock("updating");
    open();
    expect(await screen.findByText("Updating: Downloading")).toBeInTheDocument();
    expect(screen.queryByText(/has not started the update/)).toBeNull();
  });

  it("follows a pretend update to its end and loads the new app", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
      open();
      await user.click(await screen.findByRole("button", { name: `Update to ${MOCK_NEWEST}` }));
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Update" }));
      expect(await screen.findByText(/^Updating: /)).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(12_000);
      await waitFor(() => expect(reloads.count).toBe(1));
      expect(await screen.findByText(`Updated to ${MOCK_NEWEST}.`)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
