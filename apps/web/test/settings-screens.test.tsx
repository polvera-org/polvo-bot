import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ORCHESTRATION_DEFAULTS, type CredentialDto } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { AGENT, SPACE, WORKSPACE } from "../src/mock/fixtures/ids";
import {
  KEY_NOT_IN_RUNS,
  SEARCH_LABEL,
  howAgentsGetIt,
  lastUsed,
  limitsOf,
  parseHosts,
  purposeOf,
  whoMayUse,
} from "../src/routes/settings/CredentialsSettings";
import { monthlyOf, standing, weeklyOf } from "../src/routes/settings/BudgetSettings";
import { safetyText } from "../src/routes/settings/AboutSettings";
import { helpersChanged } from "../src/routes/settings/AdvancedSettings";
import { money } from "../src/routes/settings/shared";
import { suggestName, usedBy, whereFrom } from "../src/routes/settings/WorkspacesSettings";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const title = (name: string) => screen.findByRole("heading", { level: 1, name });
/** The page on stage: on a wide screen the settings sidebar beside it has rows of the same names. */
const page = () => within(screen.getByRole("main"));

/** The mock changed first (as another tab or the server would), then the app opened at `path`. */
async function openAfter(path: string, change: (server: MockServer) => Promise<unknown>) {
  const server = startMockServer();
  setActiveSpaceId(SPACE.polvera);
  await change(server);
  return { server, ...mountApp(path) };
}

const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.polvera) =>
  server.fetch(`/api${path}`, {
    ...init,
    headers: { "x-space-id": space, "content-type": "application/json" },
  });

/** The credentials of a space as the API keeps them (metadata only). */
async function keysOf(server: MockServer, space: string = SPACE.polvera) {
  const res = await api(server, "/credentials", {}, space);
  return ((await res.json()) as { items: CredentialDto[] }).items;
}

describe("settings: plain helpers", () => {
  it("writes money for people", () => {
    expect(money(60, "en-US")).toBe("$60");
    expect(money(57.4, "en-US")).toBe("$57.40");
    expect(money(1234.56, "en-US")).toBe("$1,235");
  });

  it("converts weekly limits to monthly and back without drifting", () => {
    expect(monthlyOf(null)).toBeNull();
    expect(weeklyOf(null)).toBeNull();
    const weekly = weeklyOf(25)!;
    expect(Math.round(monthlyOf(weekly)!)).toBe(25);
  });

  it("never turns a small monthly limit into no money at all", () => {
    // $0.01 or $0.02 a month is under half a cent a week: still a limit, never $0.00.
    expect(weeklyOf(0.01)).toBe(0.01);
    expect(weeklyOf(0.02)).toBe(0.01);
    expect(weeklyOf(0.05)).toBe(0.01);
    // Zero is a choice of its own, and stays zero.
    expect(weeklyOf(0)).toBe(0);
  });

  it("says how close the month is to a limit", () => {
    expect(standing(10, null)).toBe("free");
    expect(standing(10, 60)).toBe("ok");
    expect(standing(50, 60)).toBe("near");
    expect(standing(60, 60)).toBe("over");
  });

  it("describes a workspace without git words", () => {
    const ws = {
      id: "w",
      name: "site",
      source: { kind: "clone" as const, url: "https://git.example.com/cobu/shop-site.git" },
      defaultBranch: "main",
      status: "ready" as const,
      createdAt: "",
      updatedAt: "",
    };
    expect(whereFrom(ws)).toBe("Copied from git.example.com/cobu/shop-site");
    expect(usedBy(ws, [])).toBe("No agent starts here yet");
    expect(suggestName("https://git.example.com/cobu/shop-site.git")).toBe("shop-site");
    expect(suggestName("https://github.com/octocat/Hello-World")).toBe("hello-world");
    expect(suggestName("git@github.com:octocat/Hello-World.git")).toBe("hello-world");
    expect(suggestName("git@git.example.com:shop.git")).toBe("shop");
    expect(suggestName("~/work/My Project/")).toBe("my-project");
  });

  it("explains what a key is for, who may use it and when it was last used", () => {
    const key = {
      id: "k",
      name: "OpenRouter",
      type: "api_key" as const,
      allowedHosts: ["openrouter.ai"],
      pluginId: null,
      proxy: null,
      lastUsedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    expect(purposeOf(key)).toMatch(/pick the best program/);
    expect(whoMayUse(key, [])).toMatch(/polvo itself/);
    // A web key is every agent's while no agent holds it; granted, it is theirs alone.
    const search = { ...key, id: "s", name: "Tavily", allowedHosts: ["api.tavily.com"] };
    expect(whoMayUse(search, [])).toBe("Who may use it: every agent's web search");
    const juno = { id: "a", name: "Juno", credentialIds: ["s"] } as unknown as Parameters<typeof whoMayUse>[1][number];
    expect(whoMayUse(search, [juno])).toBe("Who may use it: Juno");
    expect(whoMayUse(key, [])).toMatch(/every agent's web questions/);
    // An OpenRouter subdomain counts as the routing key, as the web tools match it.
    expect(purposeOf({ ...key, id: "r", allowedHosts: ["api.openrouter.ai"] })).toMatch(/pick the best program/);
    expect(purposeOf({ ...key, id: "n", allowedHosts: ["notopenrouter.ai"] })).not.toMatch(/pick the best program/);
    expect(lastUsed(null)).toBe("Never used");
    expect(lastUsed(new Date(Date.now() - 3 * 3_600_000).toISOString())).toMatch(/3 hours ago/);
  });

  it("says how a granted key reaches an agent: polvo's tools, or its proxy for an inference key (#330)", () => {
    const key = {
      id: "k",
      name: "OpenRouter",
      type: "api_key" as const,
      allowedHosts: ["openrouter.ai", "eu.openrouter.ai"],
      pluginId: null,
      proxy: null,
      lastUsedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    // An agent never reads a key, in a variable or a file: the screen says so plainly.
    expect(KEY_NOT_IN_RUNS).toBe("An agent never sees a key you tick for it: no run holds it, in a variable or a file.");
    // OpenRouter: the web tools, plus the run's own code through the proxy, with the exact names.
    const router = howAgentsGetIt(key);
    expect(router).toMatch(/web questions and calls use it/);
    expect(router).toMatch(/runs can call openrouter\.ai, eu\.openrouter\.ai through polvo's proxy/);
    expect(router).toMatch(/OPENROUTER_BASE_URL \(also OPENROUTER_API_BASE\) and OPENROUTER_API_KEY, from their next message/);
    expect(router).toMatch(/OPENROUTER_API_KEY holds a token for that one run, never the key/);
    // Network off is not "nothing goes out" for a run holding such a key (owner, 2026-12-08).
    expect(router).toMatch(/never sees the key itself\. Runs with the network off still reach these domains through the proxy\. /);
    // The harnesses that keep the names to themselves (#394): crabagent on its own sandbox or on
    // this provider. Codex keeps only OPENAI_*; pi runs get both since #417.
    expect(router).toMatch(/ crabagent runs on their own sandbox or on this provider don't get them yet\.$/);
    expect(router).not.toMatch(/Codex/);
    expect(router).not.toMatch(/\bpi\b/);
    // OpenAI: the run's code only, and Codex runs skip the names (owner, 2026-12-08).
    const openai = howAgentsGetIt({ ...key, allowedHosts: ["api.openai.com"] });
    expect(openai).toMatch(/^Ticked agents' runs can call api\.openai\.com through polvo's proxy/);
    expect(openai).toMatch(/OPENAI_BASE_URL \(also OPENAI_API_BASE\) and OPENAI_API_KEY, from their next message/);
    expect(openai).toMatch(/OPENAI_API_KEY holds a token for that one run, never the key/);
    expect(openai).toMatch(/Runs with the network off still reach these domains through the proxy\./);
    expect(openai).toMatch(/ Codex runs don't get them yet, nor crabagent runs on their own sandbox or on this provider\.$/);
    expect(openai).not.toMatch(/\bpi\b/);
    expect(openai).not.toMatch(/web questions/);
    // A plugin's key is never proxied, whatever its host.
    expect(howAgentsGetIt({ ...key, allowedHosts: ["api.openai.com"], pluginId: "research" })).not.toMatch(/OPENAI_/);
    // A username and password is never proxied either.
    expect(howAgentsGetIt({ ...key, type: "basic", allowedHosts: ["api.openai.com"] })).not.toMatch(/OPENAI_/);
    const search = { ...key, allowedHosts: ["api.tavily.com"] };
    expect(howAgentsGetIt(search)).toMatch(/web searches use it/);
    expect(howAgentsGetIt(search)).toContain(KEY_NOT_IN_RUNS);
    expect(howAgentsGetIt(search)).not.toMatch(/proxy/);
    expect(howAgentsGetIt({ ...key, allowedHosts: ["news.example.com"], pluginId: "research" })).toMatch(
      /The Research plugin's tools use it for the agents ticked here/,
    );
    // A harness's own key is the plugin's: ticking agents changes nothing.
    expect(howAgentsGetIt({ ...key, allowedHosts: ["api.anthropic.com"], pluginId: "claude" })).toMatch(
      /The Claude Code plugin uses it itself; ticking agents changes nothing/,
    );
    // Only plugins whose tools check a grant (credential slots) promise ticked agents anything.
    expect(howAgentsGetIt({ ...key, allowedHosts: ["api.github.com"], pluginId: "github" })).toMatch(
      /The GitHub plugin's tools use it for the agents ticked here/,
    );
    expect(howAgentsGetIt({ ...key, allowedHosts: ["slack.com"], pluginId: "slack" })).toMatch(
      /The Slack plugin's tools use it for the agents ticked here/,
    );
    const voice = howAgentsGetIt({ ...key, allowedHosts: ["api.elevenlabs.io"], pluginId: "elevenlabs" });
    expect(voice).toMatch(/The ElevenLabs plugin uses it itself; ticking agents changes nothing/);
    expect(voice).not.toMatch(/ticked here/);
    // A plugin nobody listed gets the safe text, never the promise.
    expect(howAgentsGetIt({ ...key, allowedHosts: ["api.example.com"], pluginId: "newthing" })).toMatch(
      /The newthing plugin uses it itself; ticking agents changes nothing/,
    );
    // Nothing reads a key for any other website on an agent's behalf yet (#383).
    const other = howAgentsGetIt({ ...key, allowedHosts: ["api.example.com"] });
    expect(other).toMatch(/No tool uses a key for another website yet/);
    expect(other).toContain(KEY_NOT_IN_RUNS);
  });

  it("reads the domains an owner types, and says a proxied key's limits (#393)", () => {
    expect(parseHosts(" OpenRouter.ai,\n eu.openrouter.ai  , openrouter.ai\n")).toEqual([
      "openrouter.ai",
      "eu.openrouter.ai",
    ]);
    expect(parseHosts("")).toEqual([]);
    const key = {
      id: "k",
      name: "OpenRouter",
      type: "api_key" as const,
      allowedHosts: ["openrouter.ai"],
      pluginId: null,
      proxy: null,
      lastUsedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    expect(limitsOf(key)).toBe("Up to 200 requests a run and 60 a minute; spend counts against the run's budget");
    expect(limitsOf({ ...key, proxy: { maxRequestsPerRun: 50, maxRunSpendMicrousd: 2_500_000 } })).toBe(
      "Up to 50 requests a run and 60 a minute, and $2.50 a run",
    );
    expect(limitsOf({ ...key, allowedHosts: ["api.openai.com"], proxy: { maxRequestsPerMinute: 10 } })).toBe(
      "Up to 200 requests a run and 10 a minute",
    );
    expect(limitsOf({ ...key, allowedHosts: ["api.tavily.com"] })).toBeNull();
    expect(limitsOf({ ...key, pluginId: "research" })).toBeNull();
  });

  it("says in plain words where it runs and what that means", () => {
    expect(safetyText({ version: "1", build: null, isolation: "none", host: "This Mac", demo: false })).toMatch(
      /run on this machine as you.*POLVO_ISOLATION=none/,
    );
    expect(safetyText({ version: "1", build: null, isolation: "none", host: "x", demo: true })).toMatch(/demo/i);
    expect(safetyText({ version: "1", build: null, isolation: "user", host: "x", demo: false })).toMatch(/their own user/);
    expect(safetyText({ version: "1", build: null, isolation: "sandcrab", host: "x", demo: false })).toMatch(
      /their own user.*a sandbox of its own/,
    );
  });
});

describe("settings: the mock speaks the settings contract", () => {
  it("splits the month's spend by agent and keeps limits", async () => {
    const { server } = renderApp("/", polvera);
    const res = await api(server, "/budget");
    const b = await res.json();
    expect(b.byAgent.length).toBeGreaterThan(1);
    const sum = b.byAgent.reduce((s: number, a: { spentUsd: number }) => s + a.spentUsd, 0);
    expect(Math.abs(sum - b.spentThisMonthUsd)).toBeLessThan(0.02);
    expect(b.byAgent[0].spentUsd).toBeGreaterThanOrEqual(b.byAgent[1].spentUsd);
    const patched = await (
      await api(server, "/budget", {
        method: "PATCH",
        body: JSON.stringify({ monthlyLimitUsd: null }),
      })
    ).json();
    expect(patched.monthlyLimitUsd).toBeNull();
  });

  it("reads and changes the space's time zone, refusing an unknown one", async () => {
    const { server } = renderApp("/", polvera);
    expect(await (await api(server, "/space/settings")).json()).toEqual({
      timezone: "America/Sao_Paulo",
      mergeMaxLines: 1000,
      mergeMaxFiles: 25,
      mergeMaxConflictFiles: 5,
      maxChildren: 5,
      protectProduction: true,
      // None stored in the demo: the oldest agent with Can lead and direct chat.
      mainAgentId: AGENT.polLesson,
    });
    const ok = await api(server, "/space/settings", {
      method: "PATCH",
      body: JSON.stringify({ timezone: "Europe/Lisbon" }),
    });
    expect((await ok.json()).timezone).toBe("Europe/Lisbon");
    const bad = await api(server, "/space/settings", {
      method: "PATCH",
      body: JSON.stringify({ timezone: "Mars/Olympus" }),
    });
    expect(bad.status).toBe(400);
  });

  it("keeps the four lead limits, and refuses one out of bounds", async () => {
    const { server } = renderApp("/", polvera);
    const ok = await api(server, "/space/settings", {
      method: "PATCH",
      body: JSON.stringify({ mergeMaxLines: 400, maxChildren: 2 }),
    });
    expect(await ok.json()).toMatchObject({ mergeMaxLines: 400, maxChildren: 2, mergeMaxFiles: 25 });
    const bad = await api(server, "/space/settings", {
      method: "PATCH",
      body: JSON.stringify({ maxChildren: -1 }),
    });
    expect(bad.status).toBe(400);
  });

  it("saves a folder's check command, and an empty one as none", async () => {
    const { server } = renderApp("/", polvera);
    const id = WORKSPACE.polBook;
    const set = await api(server, `/workspaces/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ checkCommand: "pnpm test" }),
    });
    expect((await set.json()).checkCommand).toBe("pnpm test");
    const cleared = await api(server, `/workspaces/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ checkCommand: "" }),
    });
    expect((await cleared.json()).checkCommand).toBeNull();
  });

  it("checks a workspace, and archives a space but never the last", async () => {
    const { server } = renderApp("/", polvera);
    const list = (await (await api(server, "/workspaces")).json()).items as {
      id: string;
      name: string;
    }[];
    const missing = list.find((w) => w.name === "zine-notes")!;
    const good = list.find((w) => w.name === "book")!;
    expect(
      (await (await api(server, `/workspaces/${good.id}/check`, { method: "POST" })).json()).ok,
    ).toBe(true);
    const bad = await (
      await api(server, `/workspaces/${missing.id}/check`, { method: "POST" })
    ).json();
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/no folder/i);

    expect((await api(server, `/spaces/${SPACE.cobu}/archive`, { method: "POST" })).status).toBe(
      204,
    );
    expect((await api(server, `/spaces/${SPACE.mavu}/archive`, { method: "POST" })).status).toBe(
      204,
    );
    expect((await api(server, `/spaces/${SPACE.polvera}/archive`, { method: "POST" })).status).toBe(
      409,
    );
  });

  it("never sends a secret back", async () => {
    const { server } = renderApp("/", polvera);
    const res = await api(server, "/credentials", {
      method: "POST",
      body: JSON.stringify({
        name: "Test",
        type: "api_key",
        allowedHosts: ["api.example.com"],
        secret: "sk-very-secret",
      }),
    });
    expect(JSON.stringify(await res.json())).not.toContain("sk-very-secret");
    expect(JSON.stringify(await (await api(server, "/credentials")).json())).not.toContain(
      "sk-very-secret",
    );
  });
});

describe("settings home", () => {
  it("leads to everything, with the owner and the space on top", async () => {
    renderApp("/settings", polvera);
    expect(await title("Settings")).toBeInTheDocument();
    const space = await page().findByRole("link", { name: /polvera/i });
    expect(space).toHaveAttribute("href", "/settings/spaces");
    for (const label of ["AI connection", "Folders", "Keys & logins", "Spending", "General", "Advanced", "About"])
      expect(page().getByRole("link", { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    // the spending row shows this month's spend
    await waitFor(() =>
      expect(page().getByRole("link", { name: /^Spending/ })).toHaveTextContent("$"),
    );
    // a program is ready in the demo space: the row says which, and nothing waits on you
    await waitFor(() =>
      expect(page().getByRole("link", { name: /^AI connection/ })).toHaveTextContent(
        /Claude Code.*ready/,
      ),
    );
    expect(document.querySelector(".polvo-status--needs")).toBeNull();
  });

  it("with one space, the space waits behind Advanced", async () => {
    await openAfter("/settings", async (server) => {
      for (const id of [SPACE.cobu, SPACE.mavu])
        await api(server, `/spaces/${id}/archive`, { method: "POST" });
    });
    expect(await title("Settings")).toBeInTheDocument();
    await page().findByRole("link", { name: /^AI connection/ });
    expect(page().queryByRole("link", { name: /^polvera/ })).toBeNull();
  });

  it("says, in one place, when no program is ready", async () => {
    await openAfter("/settings", (server) =>
      api(server, "/plugins/claude/demo", { method: "POST", body: JSON.stringify({ scenario: "not_installed" }) }),
    );
    expect(await title("Settings")).toBeInTheDocument();
    const row = await page().findByRole("link", { name: /^AI connection/ });
    await waitFor(() => expect(row).toHaveTextContent("Not connected"));
    expect(row.querySelector(".polvo-status--needs")).not.toBeNull();
  });
});

describe("AI connection", () => {
  it("lists the programs switched on, how each is paid for, and what works without asking", async () => {
    await openAfter("/settings/ai", (server) =>
      api(server, "/plugins/claude", {
        method: "PATCH",
        body: JSON.stringify({ config: { approvals: "auto", billing: "subscription" } }),
      }),
    );
    expect(await title("AI connection")).toBeInTheDocument();
    const claude = await screen.findByRole("link", { name: /^Claude Code/ });
    expect(claude).toHaveAttribute("href", "/plugins/claude");
    expect(claude).toHaveTextContent("Uses your plan");
    expect(claude).toHaveTextContent("Ready");
    expect(claude).toHaveTextContent("Works without asking you first");
    expect(screen.getByRole("link", { name: /^Use another program/ })).toHaveAttribute("href", "/plugins");
  });

  it("names approving on its own on a program that is on but not ready, outside any disclosure", async () => {
    await openAfter("/settings/ai", async (server) => {
      await api(server, "/plugins/claude/demo", {
        method: "POST",
        body: JSON.stringify({ scenario: "not_signed_in" }),
      });
      await api(server, "/plugins/claude", {
        method: "PATCH",
        body: JSON.stringify({ config: { approvals: "auto" } }),
      });
    });
    await screen.findByRole("button", { name: "Log in with your Claude account" });
    const warn = screen.getByText("Works without asking you first");
    // On the program's head, not tucked in the connect piece or a closed Advanced.
    expect(warn.closest(".set-program__head")).not.toBeNull();
    expect(warn.closest("details, [hidden]")).toBeNull();
  });

  it("shows the connect piece in place for a program that is not ready", async () => {
    await openAfter("/settings/ai", (server) =>
      api(server, "/plugins/claude/demo", { method: "POST", body: JSON.stringify({ scenario: "not_installed" }) }),
    );
    expect(await screen.findByRole("button", { name: "Install Claude Code" })).toBeInTheDocument();
    expect(screen.getAllByText("Needs you").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: /^Claude Code/ })).toBeNull();
  });
});

describe("your account", () => {
  it("says who is signed in, signs out, and keeps the account delete last", async () => {
    renderApp("/settings/account", polvera);
    expect(await title("Your account")).toBeInTheDocument();
    expect(await screen.findByText(/signed in on this device/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Sign out/ })).toBeInTheDocument();
    const del = screen.getByRole("button", { name: /^Delete account/ });
    expect(del.className).toMatch(/danger/);
    expect(screen.queryByRole("button", { name: /^Delete this space/ })).toBeNull();
  });
});

describe("advanced", () => {
  it("is a calm menu of what most people never change, with the space delete last", async () => {
    renderApp("/settings/advanced", polvera);
    expect(await title("Advanced")).toBeInTheDocument();
    expect(screen.getByText("You can leave all of this alone. The defaults are safe.")).toBeInTheDocument();
    for (const [label, to] of [
      ["Helpers and merging", "/settings/leads"],
      ["Network and safety checks", "/settings/security"],
      ["Spaces", "/settings/spaces"],
    ] as const)
      expect(page().getByRole("link", { name: new RegExp(`^${label}`) })).toHaveAttribute("href", to);
    const buttons = page().getAllByRole("button");
    expect(buttons[buttons.length - 1]).toHaveAccessibleName(/^Delete this space/);
    expect(page().queryByRole("button", { name: /^Delete account/ })).toBeNull();
  });

  it("says how many of the helper limits were changed from their defaults", async () => {
    expect(helpersChanged({ ...ORCHESTRATION_DEFAULTS })).toBe(0);
    expect(helpersChanged({ ...ORCHESTRATION_DEFAULTS, maxChildren: 3, mergeMaxFiles: 40 })).toBe(2);
    expect(helpersChanged({})).toBe(0);
    await openAfter("/settings/advanced", (server) =>
      api(server, "/space/settings", { method: "PATCH", body: JSON.stringify({ maxChildren: 3 }) }),
    );
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /^Helpers and merging/ })).toHaveTextContent("1 changed"),
    );
  });

  it("left at the defaults, the helpers row says nothing", async () => {
    renderApp("/settings/advanced", polvera);
    expect(await title("Advanced")).toBeInTheDocument();
    const row = await page().findByRole("link", { name: /^Helpers and merging/ });
    await page().findByRole("link", { name: /^Spaces/ });
    expect(row).not.toHaveTextContent(/changed/);
  });

  it("the pages behind it go back to it", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/advanced", polvera);
    await user.click(await screen.findByRole("link", { name: /^Helpers and merging/ }));
    expect(await title("Helpers and merging")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/settings/advanced"));
  });
});

describe("general", () => {
  it("switches the theme at once and renames the space with a guard", async () => {
    const user = userEvent.setup();
    renderApp("/settings/general", polvera);
    expect(await title("General")).toBeInTheDocument();
    await user.click(await screen.findByRole("radio", { name: /dark/i }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    await user.click(screen.getByRole("radio", { name: /light/i }));
    expect(document.documentElement.dataset.theme).toBe("light");

    const name = await screen.findByLabelText("Name");
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    await user.clear(name);
    await user.type(name, "polvera studio");
    await user.click(await screen.findByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull());
    expect(await screen.findByDisplayValue("polvera studio")).toBeInTheDocument();
  });

  it("will not save an empty name", async () => {
    const user = userEvent.setup();
    renderApp("/settings/general", polvera);
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    expect(await screen.findByText("Give the space a name.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });
});

describe("spaces", () => {
  it("marks the current space, says what a space is, and adds another", async () => {
    const user = userEvent.setup();
    renderApp("/settings/spaces", polvera);
    expect(await title("Spaces")).toBeInTheDocument();
    expect(
      screen.getByText("A space is one company: its own agents, chats, keys and budget."),
    ).toBeInTheDocument();
    expect(await screen.findByText("You are here")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add a space" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "Atlas");
    await user.click(within(dialog).getByRole("button", { name: "Add space" }));
    expect(await screen.findByText("Atlas")).toBeInTheDocument();
  });

  it("archives only after asking, and says what happens", async () => {
    const user = userEvent.setup();
    renderApp("/settings/spaces", polvera);
    await user.click(await screen.findByRole("button", { name: "More for COBU" }));
    await user.click(await screen.findByRole("menuitem", { name: /Archive/ }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(dialog).toHaveTextContent("Archive COBU?");
    expect(dialog).toHaveTextContent(/agents stop working/i);
    expect(dialog).toHaveTextContent(/Nothing is deleted/i);
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(screen.queryByText("COBU")).toBeNull());
  });
});

describe("folders (the engineers' workspaces)", () => {
  it("calls them folders, says what one is, lists where each comes from and who uses it", async () => {
    renderApp("/settings/workspaces", polvera);
    expect(await title("Folders")).toBeInTheDocument();
    expect(screen.getByText(/A folder or code project an agent may work in/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /workspace/i })).toBeNull();
    const book = (await screen.findByText("book")).closest(".set-row") as HTMLElement;
    expect(book).toHaveTextContent("A folder on this computer: ~/work/polvera-book");
    expect(book).toHaveTextContent("Used by Lesson Writer and Zine Editor");
  });

  it("checks one: reachable, and not reachable with what to do", async () => {
    const user = userEvent.setup();
    renderApp("/settings/workspaces", polvera);
    await user.click(await screen.findByRole("button", { name: "Check book" }));
    expect(await screen.findByText("polvo can reach it")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check zine-notes" }));
    const msg = await screen.findByText(/polvo can't reach it: There is no folder/);
    expect(msg).toHaveTextContent(/remove this workspace/);
  });

  it("a folder that failed says why before any check, not that polvo couldn't reach it (#125)", async () => {
    renderApp("/settings/workspaces", polvera);
    const row = (await screen.findByText("zine-notes")).closest(".set-row") as HTMLElement;
    const status = within(row).getByRole("status");
    expect(status).toHaveTextContent(
      "There is no folder at ~/work/zine-notes. Check the folder is still there, or remove this workspace.",
    );
    expect(status).not.toHaveTextContent(/couldn't reach/);
  });

  it("adds an empty folder from a name alone", async () => {
    const user = userEvent.setup();
    renderApp("/settings/workspaces", polvera);
    await user.click(await screen.findByRole("button", { name: "Add a folder" }));
    const dialog = await screen.findByRole("dialog");
    // git words stay behind the disclosure
    expect(within(dialog).queryByText(/git address/i)).toBeNull();
    await user.type(within(dialog).getByLabelText("Name"), "Notes");
    await user.click(within(dialog).getByRole("button", { name: "Add folder" }));
    expect(await screen.findByText("Notes")).toBeInTheDocument();
  });

  it("picks a folder I have with the folder picker, the same sheet as the Folders tab", async () => {
    const user = userEvent.setup();
    renderApp("/settings/workspaces", polvera);
    await user.click(await screen.findByRole("button", { name: "Add a folder" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("radio", { name: "A folder I have" }));
    expect(dialog.getByText("These are the folders on the computer running polvo.")).toBeInTheDocument();
    await user.click(
      within(await dialog.findByRole("region", { name: "Folders in /home/you" })).getByRole("button", { name: "work" }),
    );
    await user.click(
      within(await dialog.findByRole("region", { name: "Folders in /home/you/work" })).getByRole("button", { name: "website" }),
    );
    await dialog.findByRole("region", { name: "Folders in /home/you/work/website" });
    await user.click(dialog.getByRole("button", { name: "Use this folder" }));
    expect(dialog.getByLabelText("Name")).toHaveValue("website");
    await user.click(dialog.getByRole("button", { name: "Add folder" }));
    expect(await screen.findByText("A folder on this computer: /home/you/work/website")).toBeInTheDocument();
  });

  it("asks before removing and says what happens to the agents", async () => {
    const user = userEvent.setup();
    renderApp("/settings/workspaces", polvera);
    await user.click(await screen.findByRole("button", { name: "More for book" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove/ }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(dialog).toHaveTextContent("Remove book?");
    expect(dialog).toHaveTextContent(
      /Lesson Writer, Zine Editor will start in an empty folder of their own/,
    );
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(screen.queryByText("A folder on this computer: ~/work/polvera-book")).toBeNull(),
    );
  });
});

describe("keys & logins", () => {
  it("reassures first and offers the two optional extras as ready-made rows", async () => {
    renderApp("/settings/credentials", polvera);
    expect(await title("Keys & logins")).toBeInTheDocument();
    expect(screen.getByText(/never shown again/i)).toBeInTheDocument();
    const extras = await screen.findByRole("region", { name: "Optional extras" });
    expect(
      within(extras).getByText("Better answers about the web, and help writing instructions (OpenRouter)"),
    ).toBeInTheDocument();
    expect(within(extras).getByText(/pick the best program for each job/)).toBeInTheDocument();
    expect(screen.queryByText("Model routing (OpenRouter)")).toBeNull();
    const row = (await screen.findByText("News search API")).closest(".set-row") as HTMLElement;
    expect(row).toHaveTextContent(/Last used/);
    expect(row).toHaveTextContent("Who may use it: the Research plugin");
    // How a key reaches an agent, before any is granted (#330): never readable by it.
    expect(screen.getByText(/no run holds it, in a variable or a file/)).toBeInTheDocument();
  });

  it("a known key is three steps and one field; the rest waits under Advanced", async () => {
    const user = userEvent.setup();
    renderApp("/settings/credentials", polvera);
    await user.click(await screen.findByRole("button", { name: "Add key" }));
    const dialog = await screen.findByRole("dialog");
    const steps = within(dialog).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(steps[0]).toHaveTextContent(/openrouter\.ai/);
    expect(within(dialog).queryByRole("combobox", { name: "What is it for?" })).toBeNull();
    expect(within(dialog).queryByLabelText("Name")).toBeNull();
    expect(within(dialog).queryByText("Who may use it?")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: /^Advanced/ }));
    expect(within(dialog).getByLabelText("Name")).toHaveValue("OpenRouter");
    expect(within(dialog).getByText("Who may use it?")).toBeInTheDocument();
    // The website is the kind's own to start with; more of the provider's may be added (#393).
    const site = within(dialog).getByLabelText("Only on these websites");
    expect(site).toHaveValue("openrouter.ai");
    expect(site).not.toHaveAttribute("readonly");
  });

  it("a known key goes only to its provider's websites, one or more (#393)", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", polvera);
    await user.click(await screen.findByRole("button", { name: "Add key" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /^Advanced/ }));
    const site = within(dialog).getByLabelText("Only on these websites");
    await user.type(site, ", evil.example.com");
    await user.type(within(dialog).getByLabelText("The secret"), "sk-or-v1-abc123");
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    expect(
      await within(dialog).findByText("An OpenRouter key goes only to openrouter.ai, *.openrouter.ai."),
    ).toBeInTheDocument();
    const before = await keysOf(server);
    expect(before.some((k) => k.name === "OpenRouter")).toBe(false);
    await user.clear(site);
    await user.type(site, "openrouter.ai,\neu.openrouter.ai");
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const keys = await keysOf(server);
    expect(keys.find((k) => k.name === "OpenRouter")?.allowedHosts).toEqual([
      "openrouter.ai",
      "eu.openrouter.ai",
    ]);
  });

  it("a Tavily key goes only to tavily.com and its subdomains (#393)", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", polvera);
    await user.click((await screen.findAllByRole("button", { name: "Add a key" }))[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("combobox", { name: "What is it for?" }));
    await user.click(await screen.findByRole("option", { name: SEARCH_LABEL }));
    await user.click(within(dialog).getByRole("button", { name: /^Advanced/ }));
    const site = within(dialog).getByLabelText("Only on these websites");
    expect(site).toHaveValue("api.tavily.com");
    await user.type(site, ", evil.example.com");
    await user.type(within(dialog).getByLabelText("The secret"), "tvly-abc123");
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    expect(await within(dialog).findByText("A Tavily key goes only to tavily.com.")).toBeInTheDocument();
    expect((await keysOf(server)).filter((k) => k.name === "Tavily")).toEqual([]);
    await user.clear(site);
    await user.type(site, "api.tavly.com");
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    expect(await within(dialog).findByText("A Tavily key goes only to tavily.com.")).toBeInTheDocument();
    await user.clear(site);
    await user.type(site, "api.tavily.com, tavily.com");
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const keys = await keysOf(server);
    expect(keys.find((k) => k.name === "Tavily")?.allowedHosts).toEqual(["api.tavily.com", "tavily.com"]);
  });

  it("adds an OpenAI key from its preset, with the steps and the proxy's names (#393)", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", polvera);
    await user.click((await screen.findAllByRole("button", { name: "Add a key" }))[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("combobox", { name: "What is it for?" }));
    await user.click(await screen.findByRole("option", { name: "OpenAI" }));
    const steps = within(dialog).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(within(steps[0]!).getByRole("link", { name: "platform.openai.com" })).toHaveAttribute(
      "href",
      "https://platform.openai.com/api-keys",
    );
    expect(within(dialog).getByLabelText("Name")).toHaveValue("OpenAI");
    expect(dialog).toHaveTextContent(/OPENAI_BASE_URL \(also OPENAI_API_BASE\) and OPENAI_API_KEY/);
    await user.type(within(dialog).getByLabelText("The secret"), "sk-proj-abc123");
    await user.click(within(dialog).getByRole("checkbox", { name: /Researcher/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.innerHTML).not.toContain("sk-proj-abc123");
    const keys = await keysOf(server);
    expect(keys.find((k) => k.name === "OpenAI")).toMatchObject({
      type: "api_key",
      allowedHosts: ["api.openai.com"],
      pluginId: null,
    });
    const row = (await screen.findByText("OpenAI")).closest(".set-row") as HTMLElement;
    expect(row).toHaveTextContent(/Lets ticked agents' own code call OpenAI/);
    expect(row).toHaveTextContent("Up to 200 requests a run and 60 a minute");
    expect(row).toHaveTextContent(/Who may use it: Researcher/);
  });

  it("another website keeps every field in view", async () => {
    const user = userEvent.setup();
    renderApp("/settings/credentials", polvera);
    await user.click((await screen.findAllByRole("button", { name: "Add a key" }))[0]!);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("combobox", { name: "What is it for?" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Name")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Which website or service?")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("The secret")).toBeInTheDocument();
    expect(within(dialog).getByText("Who may use it?")).toBeInTheDocument();
  });

  it("saves a key and the secret is gone from the screen", async () => {
    const user = userEvent.setup();
    renderApp("/settings/credentials", polvera);
    await user.click(await screen.findByRole("button", { name: "Add key" }));
    const dialog = await screen.findByRole("dialog");
    const secret = within(dialog).getByLabelText("The secret");
    expect(secret).toHaveAttribute("type", "password");
    await user.type(secret, "sk-or-v1-abc123");
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain("sk-or-v1-abc123");
    expect(document.body.innerHTML).not.toContain("sk-or-v1-abc123");
    // the ready-made row has become a real one
    const row = (await screen.findByText("OpenRouter")).closest(".set-row") as HTMLElement;
    expect(row).toHaveTextContent("Never used");
    expect(screen.queryByRole("button", { name: "Add key" })).toBeNull();
  });

  it("will not save without the secret", async () => {
    const user = userEvent.setup();
    renderApp("/settings/credentials", polvera);
    await user.click(await screen.findByRole("button", { name: "Add key" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save key" }));
    expect(await within(dialog).findByText("Paste the key or token.")).toBeInTheDocument();
  });

  it("replaces a secret and removes a key after saying what stops", async () => {
    const user = userEvent.setup();
    renderApp("/settings/credentials", polvera);
    await user.click(
      await screen.findByRole("button", { name: /Replace the secret of News search API/ }),
    );
    const sheet = await screen.findByRole("dialog");
    await user.type(within(sheet).getByLabelText("The new secret"), "new-secret");
    await user.click(within(sheet).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.innerHTML).not.toContain("new-secret");

    await user.click(screen.getByRole("button", { name: "More for News search API" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove/ }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(dialog).toHaveTextContent(/Research plugin stops working/);
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("News search API")).toBeNull());
  });

  it("removing a key for another website that agents hold promises nothing they lose (#330)", async () => {
    const user = userEvent.setup();
    renderApp("/settings/credentials", polvera);
    await user.click((await screen.findAllByRole("button", { name: "Add a key" }))[0]!);
    const sheet = await screen.findByRole("dialog");
    await user.type(within(sheet).getByLabelText("Name"), "Weather API");
    await user.type(within(sheet).getByLabelText("Which website or service?"), "api.weather.example.com");
    await user.type(within(sheet).getByLabelText("The secret"), "w-secret");
    await user.click(within(sheet).getByRole("checkbox", { name: /Researcher/ }));
    await user.click(within(sheet).getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(/Who may use it: .*Researcher/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More for Weather API" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove/ }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(dialog).toHaveTextContent(/No tool uses it yet, so no agent loses anything/);
    expect(dialog).not.toHaveTextContent(/sign in/);
  });

  it("lets the owner choose which agents may use a key", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", polvera);
    await user.click(await screen.findByRole("button", { name: "More for News search API" }));
    await user.click(await screen.findByRole("menuitem", { name: /Who may use it/ }));
    const sheet = await screen.findByRole("dialog");
    // The grant sheet says how the key reaches the agents ticked: no variable name, none (#330).
    expect(sheet).toHaveTextContent(/The Research plugin's tools use it for the agents ticked here/);
    expect(sheet).toHaveTextContent(/no run holds it, in a variable or a file/);
    expect(sheet).not.toHaveTextContent(/sign in to/);
    await user.click(await within(sheet).findByRole("checkbox", { name: /Researcher/ }));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const agent = await (await api(server, `/agents/${AGENT.polResearch}`)).json();
    expect(agent.credentialIds).toHaveLength(1);
    expect(await screen.findByText(/Who may use it: .*Researcher/)).toBeInTheDocument();
  });
});

const mavu = { spaceId: SPACE.mavu };

describe("keys & logins: domains and limits (#393)", () => {
  it("shows both inference keys with their proxy names, domains and limits", async () => {
    renderApp("/settings/credentials", mavu);
    const router = (await screen.findByText("OpenRouter")).closest(".set-row") as HTMLElement;
    expect(router).toHaveTextContent(/Up to 100 requests a run and 60 a minute/);
    const openai = screen.getByText("OpenAI").closest(".set-row") as HTMLElement;
    expect(openai).toHaveTextContent(/Lets ticked agents' own code call OpenAI/);
    expect(openai).toHaveTextContent("Up to 200 requests a run and 60 a minute");
  });

  it("edits an OpenRouter key's domains, request caps and spend cap", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", mavu);
    await user.click(await screen.findByRole("button", { name: "More for OpenRouter" }));
    await user.click(await screen.findByRole("menuitem", { name: /Domains & limits/ }));
    const sheet = await screen.findByRole("dialog", { name: "Domains & limits" });
    // Names and domains come from the provider table, never typed in the screen.
    expect(sheet).toHaveTextContent(/OPENROUTER_BASE_URL \(also OPENROUTER_API_BASE\) and OPENROUTER_API_KEY/);
    expect(sheet).toHaveTextContent(/never the key/);
    const domains = within(sheet).getByLabelText("Allowed domains");
    expect(domains).toHaveValue("openrouter.ai");
    const perRun = within(sheet).getByLabelText("Most requests in one run");
    expect(perRun).toHaveValue(100);
    expect(perRun).toHaveAttribute("placeholder", "200");
    expect(within(sheet).getByLabelText("Most requests in a minute")).toHaveAttribute("placeholder", "60");
    await user.clear(domains);
    await user.type(domains, "openrouter.ai\neu.openrouter.ai");
    await user.clear(perRun);
    await user.type(perRun, "50");
    await user.type(within(sheet).getByLabelText("Most requests in a minute"), "10");
    await user.type(within(sheet).getByLabelText("Most spend in one run (USD)"), "2.5");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = (await keysOf(server, SPACE.mavu)).find((k) => k.name === "OpenRouter");
    expect(saved?.allowedHosts).toEqual(["openrouter.ai", "eu.openrouter.ai"]);
    expect(saved?.proxy).toEqual({
      maxRequestsPerRun: 50,
      maxRequestsPerMinute: 10,
      maxRunSpendMicrousd: 2_500_000,
    });
    const row = screen.getByText("OpenRouter").closest(".set-row") as HTMLElement;
    expect(row).toHaveTextContent("Up to 50 requests a run and 10 a minute, and $2.50 a run");
  });

  it("blank limits go back to the defaults; routes set through the API are kept", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", mavu);
    const id = (await keysOf(server, SPACE.mavu)).find((k) => k.name === "OpenRouter")!.id;
    const routes = ["POST /v1/chat/completions"];
    const set = await api(
      server,
      `/credentials/${id}`,
      { method: "PATCH", body: JSON.stringify({ proxy: { allowedRoutes: routes, maxRequestsPerRun: 100 } }) },
      SPACE.mavu,
    );
    expect(set.status).toBe(200);
    await user.click(await screen.findByRole("button", { name: "More for OpenRouter" }));
    await user.click(await screen.findByRole("menuitem", { name: /Domains & limits/ }));
    const sheet = await screen.findByRole("dialog", { name: "Domains & limits" });
    await user.clear(within(sheet).getByLabelText("Most requests in one run"));
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await keysOf(server, SPACE.mavu)).find((k) => k.name === "OpenRouter")?.proxy).toEqual({
      allowedRoutes: routes,
    });
  });

  it("an OpenAI key has request caps but no spend cap, and stays on OpenAI's host", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", mavu);
    await user.click(await screen.findByRole("button", { name: "More for OpenAI" }));
    await user.click(await screen.findByRole("menuitem", { name: /Domains & limits/ }));
    const sheet = await screen.findByRole("dialog", { name: "Domains & limits" });
    expect(within(sheet).queryByLabelText("Most spend in one run (USD)")).toBeNull();
    const domains = within(sheet).getByLabelText("Allowed domains");
    await user.type(domains, "\nopenai.example.com");
    const perMinute = within(sheet).getByLabelText("Most requests in a minute");
    await user.type(perMinute, "601");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByText("An OpenAI key goes only to api.openai.com.")).toBeInTheDocument();
    expect(within(sheet).getByText("A whole number from 1 to 600, or blank for 60.")).toBeInTheDocument();
    expect((await keysOf(server, SPACE.mavu)).find((k) => k.name === "OpenAI")?.allowedHosts).toEqual([
      "api.openai.com",
    ]);
  });

  it("a key for another website edits its domains only; a plugin's key has no such action", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", mavu);
    await user.click(await screen.findByRole("button", { name: "More for Package registry" }));
    await user.click(await screen.findByRole("menuitem", { name: /Domains & limits/ }));
    const sheet = await screen.findByRole("dialog", { name: "Domains & limits" });
    expect(within(sheet).queryByLabelText("Most requests in one run")).toBeNull();
    const domains = within(sheet).getByLabelText("Allowed domains");
    await user.clear(domains);
    await user.type(domains, "not a host");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(sheet).findByText(/Write addresses like api\.example\.com: "not" is not one\./)).toBeInTheDocument();
    await user.clear(domains);
    await user.type(domains, "registry.example.com, *.registry.example.com");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = (await keysOf(server, SPACE.mavu)).find((k) => k.name === "Package registry");
    expect(saved?.allowedHosts).toEqual(["registry.example.com", "*.registry.example.com"]);
    expect(saved?.proxy).toBeNull();

    cleanup();
    renderApp("/settings/credentials", polvera);
    await user.click(await screen.findByRole("button", { name: "More for News search API" }));
    await screen.findByRole("menuitem", { name: /Who may use it/ });
    expect(screen.queryByRole("menuitem", { name: /Domains & limits/ })).toBeNull();
  });

  it("the mock refuses what the API refuses: proxy settings on a plugin's key or a key of no provider, account routes", async () => {
    const server = startMockServer();
    const ids = Object.fromEntries(
      (await keysOf(server, SPACE.mavu)).map(
        (k) => [k.name, k.id],
      ),
    );
    const patch = (id: string, body: unknown, space = SPACE.mavu) =>
      api(server, `/credentials/${id}`, { method: "PATCH", body: JSON.stringify(body) }, space);
    const blocked = await patch(ids.OpenRouter!, { proxy: { allowedRoutes: ["GET /v1/Keys/x"] } });
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(await blocked.json())).toContain(
      "Routes that manage the account or its billing cannot be enabled on a OpenRouter key: GET /v1/Keys/x.",
    );
    const wildcard = await patch(ids.OpenAI!, { proxy: { allowedRoutes: ["POST /v1/*"] } });
    expect(wildcard.status).toBe(400);
    const plugin = ((await keysOf(server))
      .find((k) => k.pluginId === "research"))!;
    const onPlugin = await patch(plugin.id, { proxy: { maxRequestsPerRun: 5 } }, SPACE.polvera);
    expect(onPlugin.status).toBe(400);
    expect(JSON.stringify(await onPlugin.json())).toContain("A plugin's key is used by its plugin only");
    expect((await patch(ids.OpenAI!, { proxy: { allowedRoutes: ["GET /v1/models/*"] } })).status).toBe(200);
    // A key of no provider takes no settings (#406).
    const registry = ids["Package registry"]!;
    const nowhere = await patch(registry, { proxy: { maxRequestsPerRun: 5 } });
    expect(nowhere.status).toBe(400);
    expect(JSON.stringify(await nowhere.json())).toContain("Only a key for OpenRouter or OpenAI");
    // Domains and settings are checked together: a provider's key with settings keeps its
    // provider's domains, or drops the settings in the same change.
    const moved = await patch(ids.OpenRouter!, { allowedHosts: ["registry.example.com"] });
    expect(moved.status).toBe(400);
    expect(JSON.stringify(await moved.json())).toContain("remove its proxy settings first");
    expect((await patch(ids.OpenRouter!, { allowedHosts: ["registry.example.com"], proxy: null })).status).toBe(200);
  });

  it("removing an inference key that agents hold says their runs lose the provider", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/credentials", mavu);
    const id = (await keysOf(server, SPACE.mavu)).find((k) => k.name === "OpenAI")!.id;
    await api(server, `/agents/${AGENT.mavuBuilder}`, { method: "PATCH", body: JSON.stringify({ credentialIds: [id] }) }, SPACE.mavu);
    await screen.findByText(/Who may use it: Builder/);
    await user.click(screen.getByRole("button", { name: "More for OpenAI" }));
    await user.click(await screen.findByRole("menuitem", { name: /Remove/ }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(dialog).toHaveTextContent(/Ticked agents' runs can no longer call api\.openai\.com/);
  });

  it("shows the error the API returns and keeps the sheet open", async () => {
    const user = userEvent.setup();
    const app = renderApp("/settings/credentials", mavu);
    const real = app.server.fetch;
    app.server.fetch = async (url, init) =>
      init?.method === "PATCH" && /\/credentials\//.test(String(url))
        ? new Response(
            JSON.stringify({
              error: { code: "invalid", message: "Routes that manage the account or its billing cannot be enabled on a OpenRouter key: GET /v1/keys." },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          )
        : real(url, init);
    await user.click(await screen.findByRole("button", { name: "More for OpenRouter" }));
    await user.click(await screen.findByRole("menuitem", { name: /Domains & limits/ }));
    const sheet = await screen.findByRole("dialog", { name: "Domains & limits" });
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/cannot be enabled on a OpenRouter key: GET \/v1\/keys\./)).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Domains & limits" })).toBeInTheDocument();
  });
});

describe("spending", () => {
  it("shows the month as one picture and who spent it, with no token counts", async () => {
    renderApp("/settings/budgets", polvera);
    expect(await title("Spending")).toBeInTheDocument();
    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    expect(await screen.findByText("Who spent it")).toBeInTheDocument();
    expect(screen.getByText("Researcher", { selector: ".set-who__name" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/tokens?\b/i);
    expect(screen.getByText(/At a limit an agent pauses and asks/)).toBeInTheDocument();
  });

  it("a saved amount off the presets shows Other… with the amount, and is not rewritten", async () => {
    // The demo space stops at $60 a month: not $25, $50 or $100.
    const { server } = renderApp("/settings/budgets", polvera);
    const limit = await screen.findByRole("radiogroup", { name: "Whole space, per month" });
    expect(within(limit).getByRole("radio", { name: "Other…" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("button", { name: /^Other… · \$60 a month/ })).toBeInTheDocument();
    const budget = await (await api(server, "/budget")).json();
    expect(budget.monthlyLimitUsd).toBe(60);
  });

  it("no limit is a real choice, behind Other…", async () => {
    const user = userEvent.setup();
    renderApp("/settings/budgets", polvera);
    await user.click(await screen.findByRole("button", { name: /^Other… · / }));
    const sheet = await screen.findByRole("dialog");
    await user.click(within(sheet).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "No limit" }));
    await user.click(within(sheet).getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("button", { name: /^Other… · No limit/ })).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("a preset saves as picked, in one tap", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/budgets", polvera);
    const limit = await screen.findByRole("radiogroup", { name: "Whole space, per month" });
    await user.click(within(limit).getByRole("radio", { name: "$50" }));
    await waitFor(async () =>
      expect((await (await api(server, "/budget")).json()).monthlyLimitUsd).toBe(50),
    );
    await waitFor(() =>
      expect(within(limit).getByRole("radio", { name: "$50" })).toHaveAttribute("aria-checked", "true"),
    );
    expect(screen.queryByRole("button", { name: /^Other… · / })).toBeNull();
  });

  it("Other… from a preset opens the amount sheet", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/budgets", polvera);
    const limit = await screen.findByRole("radiogroup", { name: "Whole space, per month" });
    await user.click(within(limit).getByRole("radio", { name: "$100" }));
    await waitFor(() =>
      expect(within(limit).getByRole("radio", { name: "$100" })).toHaveAttribute("aria-checked", "true"),
    );
    await user.click(within(limit).getByRole("radio", { name: "Other…" }));
    const sheet = await screen.findByRole("dialog", { name: "Limit for the whole space" });
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Cancel changes nothing.
    expect((await (await api(server, "/budget")).json()).monthlyLimitUsd).toBe(100);
    expect(within(limit).getByRole("radio", { name: "$100" })).toHaveAttribute("aria-checked", "true");
  });

  it("a single job and each agent wait under Advanced, which counts the limits set", async () => {
    const user = userEvent.setup();
    renderApp("/settings/budgets", polvera);
    // The demo space has a single-job limit ($4); its agents have none of their own.
    const toggle = await screen.findByRole("button", { name: /^Advanced · \d+ changed$/ });
    expect(screen.queryByRole("button", { name: /A single job/ })).toBeNull();
    await user.click(toggle);
    expect(screen.getByRole("button", { name: /A single job/ })).toHaveTextContent("$4");
    expect(screen.getByRole("button", { name: /^Researcher/ })).toBeInTheDocument();
  });

  it("sets an agent's limit from a custom amount", async () => {
    const user = userEvent.setup();
    const { server } = renderApp("/settings/budgets", polvera);
    await user.click(await screen.findByRole("button", { name: /^Advanced/ }));
    await user.click(await screen.findByRole("button", { name: /^Researcher/ }));
    const sheet = await screen.findByRole("dialog");
    await user.click(within(sheet).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Another amount…" }));
    await user.type(within(sheet).getByLabelText("Amount in dollars"), "40");
    await user.click(within(sheet).getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const agent = await (await api(server, `/agents/${AGENT.polResearch}`)).json();
    expect(Math.round(monthlyOf(agent.weeklyLimitUsd)!)).toBe(40);
  });

  it("refuses an amount that is not a number", async () => {
    const user = userEvent.setup();
    renderApp("/settings/budgets", polvera);
    await user.click(await screen.findByRole("button", { name: /^Advanced/ }));
    await user.click(await screen.findByRole("button", { name: /A single job/ }));
    const sheet = await screen.findByRole("dialog");
    await user.click(within(sheet).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Another amount…" }));
    await user.type(within(sheet).getByLabelText("Amount in dollars"), "lots");
    await user.click(within(sheet).getByRole("button", { name: "Save limit" }));
    expect(await within(sheet).findByText(/Write an amount in dollars/)).toBeInTheDocument();
  });
});

describe("about", () => {
  it("says where it runs and what that means, and nothing else", async () => {
    renderApp("/settings/about", polvera);
    expect(await title("About")).toBeInTheDocument();
    expect(await screen.findByText(/demo data in your browser/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Start over as a fresh install/ }),
    ).toBeInTheDocument();
    // The account, the programs and the deletes moved to their own pages.
    expect(screen.queryByText(/Signed in as/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
  });

  it("signs out from Your account", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/settings/account", polvera);
    await user.click(await screen.findByRole("button", { name: /^Sign out/ }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/sign-in|welcome/));
  });
});
