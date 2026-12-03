// "Advanced" reads the same everywhere and reports on itself (settings-simplify §7.6): the
// summary counts the settings inside that differ from their default, and a changed one wears a
// "Changed" badge. It never opens by itself for a change.
import type { SettingsField } from "@polvo/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { AdvancedDisclosure, advancedSummary } from "../src/components/Disclosure";
import type { MockServer } from "../src/mock";
import { SPACE } from "../src/mock/fixtures/ids";
import { changedKeys } from "../src/routes/plugins/formState";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, startMockServer } from "./helpers";

const api = (server: MockServer, path: string, init: RequestInit = {}) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
  });

async function openAfter(path: string, change: (server: MockServer) => Promise<unknown>) {
  const server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
  await change(server);
  return { server, ...mountApp(path) };
}

describe("the summary", () => {
  it("has four wordings", () => {
    expect(advancedSummary(undefined)).toBe("Advanced");
    expect(advancedSummary(0)).toBe("Advanced · nothing changed");
    expect(advancedSummary(1)).toBe("Advanced · 1 changed");
    expect(advancedSummary(3)).toBe("Advanced · 3 changed");
  });

  it("is the toggle, and stays closed whatever it counts", async () => {
    render(
      <AdvancedDisclosure changed={2}>
        <p>inside</p>
      </AdvancedDisclosure>,
    );
    const toggle = screen.getByRole("button", { name: "Advanced · 2 changed" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("inside")).toBeNull();
    await userEvent.setup().click(toggle);
    expect(screen.getByText("inside")).toBeInTheDocument();
  });
});

describe("what counts as changed", () => {
  const fields: SettingsField[] = [
    { key: "token", kind: "secret", label: "Token", credentialType: "api_key", advanced: true },
    {
      key: "approvals",
      kind: "select",
      label: "Approvals",
      options: [
        { value: "ask", label: "Ask me" },
        { value: "auto", label: "Approve automatically" },
      ],
      default: "ask",
      advanced: true,
    },
    { key: "turns", kind: "number", label: "Turns", default: 320, advanced: true },
    { key: "fast", kind: "toggle", label: "Fast", default: false, advanced: true },
    { key: "bin", kind: "text", label: "Binary", advanced: true },
  ];

  it("is a setting that differs from its declared default", () => {
    expect(changedKeys(fields, { approvals: "ask", turns: "320", fast: false, bin: "" })).toEqual([]);
    expect(
      changedKeys(fields, { approvals: "auto", turns: "100", fast: true, bin: "/usr/bin/x" }),
    ).toEqual(["approvals", "turns", "fast"]);
  });

  it("reads a number as a number", () => {
    expect(changedKeys(fields, { approvals: "ask", turns: "320.0", fast: false })).toEqual([]);
  });

  it("never counts a secret, nor a setting with no default", () => {
    expect(changedKeys(fields, { approvals: "ask", turns: "320", fast: false, bin: "/x" })).toEqual(
      [],
    );
  });
});

describe("a plugin page", () => {
  it("a saved Approve automatically reads Advanced · 1 changed, and is badged inside", async () => {
    await openAfter("/plugins/claude", (server) =>
      api(server, "/plugins/claude", {
        method: "PATCH",
        body: JSON.stringify({ config: { approvals: "auto" } }),
      }),
    );
    const toggle = await screen.findByRole("button", { name: "Advanced · 1 changed" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.setup().click(toggle);
    const approvals = screen.getByRole("group", { name: /^Approvals/ });
    expect(within(approvals).getByText("Changed")).toBeInTheDocument();
    expect(screen.getAllByText("Changed")).toHaveLength(1);
  });

  it("left alone, says nothing changed, with a saved key not counted", async () => {
    await openAfter("/plugins/claude", (server) =>
      api(server, "/plugins/claude", {
        method: "PATCH",
        body: JSON.stringify({ secrets: { token: "sk-ant-oat01-test" } }),
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Advanced · nothing changed" }),
    ).toBeInTheDocument();
  });
});
