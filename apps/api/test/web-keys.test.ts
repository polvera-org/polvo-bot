// Which saved key an agent's web tools use: one granted to that agent first, then a space-wide one,
// never a key granted only to other agents. A fake credential store and fake grants; no database.
import type { CredentialStore } from "@polvo/engine";
import { testSpace } from "@polvo/kernel/testing";
import { describe, expect, it } from "vitest";

import { spaceWebKeys, type WebKeyGrants } from "../src/web-keys.js";

interface Row {
  id: string;
  pluginId: string | null;
  allowedHosts: string[];
  updatedAt: Date;
  secret: string;
}

const space = testSpace();

function world(rows: Row[], grants: Record<string, string[]>) {
  const credentials = {
    configured: true,
    list: () => Promise.resolve(rows.map(({ secret: _secret, ...meta }) => meta)),
    withSecret: <T>(_space: unknown, id: string, fn: (s: { value: string }) => Promise<T>) =>
      fn({ value: rows.find((r) => r.id === id)!.secret }),
  } as unknown as CredentialStore;
  const g: WebKeyGrants = {
    granted: () => Promise.resolve(new Set(Object.values(grants).flat())),
    grantedTo: (_space, agentId) => Promise.resolve(new Set(grants[agentId] ?? [])),
  };
  return spaceWebKeys(credentials, undefined, g);
}

const row = (id: string, minute: number, host = "api.tavily.com"): Row => ({
  id,
  pluginId: null,
  allowedHosts: [host],
  updatedAt: new Date(Date.UTC(2026, 10, 25, 12, minute)),
  secret: `key-${id}`,
});

const keyOf = (keys: ReturnType<typeof world>, agentId?: string) =>
  keys.use(space, "tavily", (k) => Promise.resolve(k), agentId ? { agentId } : undefined);

describe("spaceWebKeys", () => {
  it("uses a key granted to the calling agent", async () => {
    const keys = world([row("scout", 1)], { "agent-scout": ["scout"] });
    expect(await keyOf(keys, "agent-scout")).toEqual({ found: true, value: "key-scout" });
  });

  it("never uses a key granted only to another agent", async () => {
    const keys = world([row("scout", 1)], { "agent-scout": ["scout"] });
    expect(await keyOf(keys, "agent-other")).toEqual({ found: false });
  });

  it("uses a space-wide key for any agent", async () => {
    const keys = world([row("shared", 1)], {});
    expect(await keyOf(keys, "agent-any")).toEqual({ found: true, value: "key-shared" });
  });

  it("uses space-wide keys only when no agent called", async () => {
    expect(await keyOf(world([row("scout", 1)], { "agent-scout": ["scout"] }))).toEqual({
      found: false,
    });
    expect(
      await keyOf(world([row("scout", 2), row("shared", 1)], { "agent-scout": ["scout"] })),
    ).toEqual({
      found: true,
      value: "key-shared",
    });
  });

  it("tries the agent's own keys before space-wide ones, newest first within each", async () => {
    const keys = world(
      [
        row("shared-new", 9),
        row("mine-old", 1),
        row("mine-new", 5),
        row("shared-old", 2),
        row("theirs", 10),
      ],
      { "agent-scout": ["mine-old", "mine-new"], "agent-other": ["theirs"] },
    );
    const tried: string[] = [];
    const r = await keys.use(space, "tavily", (k) => (tried.push(k), Promise.resolve(k)), {
      agentId: "agent-scout",
    });
    expect(r).toEqual({ found: true, value: "key-mine-new" });
    expect(tried).toEqual(["key-mine-new"]);

    const empty = world(
      [
        row("shared-new", 9),
        { ...row("mine-new", 5), secret: "  " },
        row("mine-old", 1),
        row("shared-old", 2),
      ],
      { "agent-scout": ["mine-old", "mine-new"] },
    );
    expect(await keyOf(empty, "agent-scout")).toEqual({ found: true, value: "key-mine-old" });
    expect(await keyOf(empty, "agent-else")).toEqual({ found: true, value: "key-shared-new" });
  });

  it("matches the provider's host and skips plugin keys", async () => {
    const keys = world(
      [
        row("router", 3, "openrouter.ai"),
        { ...row("plugin", 4), pluginId: "research" },
        row("search", 1),
      ],
      { "agent-scout": ["router", "plugin", "search"] },
    );
    expect(await keyOf(keys, "agent-scout")).toEqual({ found: true, value: "key-search" });
    expect(
      await keys.use(space, "openrouter", (k) => Promise.resolve(k), { agentId: "agent-scout" }),
    ).toEqual({
      found: true,
      value: "key-router",
    });
  });

  it("reads keys and grants on every call, so a key granted after a refused call is found next time", async () => {
    const rows: Row[] = [];
    const grants: Record<string, string[]> = {};
    const keys = world(rows, grants);
    expect(await keyOf(keys, "agent-scout")).toEqual({ found: false });
    rows.push(row("scout", 1));
    grants["agent-scout"] = ["scout"];
    expect(await keyOf(keys, "agent-scout")).toEqual({ found: true, value: "key-scout" });
  });
});
