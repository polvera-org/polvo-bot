import {
  githubConnectionSchema,
  githubLimitsSchema,
  githubOverviewSchema,
  githubRepoListSchema,
  githubRepoSchema,
  githubRunPageSchema,
  type GithubConnectionDto,
  type GithubRunDto,
} from "@polvo/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { GITHUB_SCENARIOS } from "../src/mock/fixtures/github";
import { SPACE } from "../src/mock/fixtures/ids";
import { GITHUB_DEMO_STATES } from "../src/routes/settings/GithubSettings";
import {
  approvalHref,
  filterRepos,
  findingsText,
  LOOP_WAITS,
  loopWaits,
  repoLine,
  runFace,
  runLabel,
  runTone,
  tokenState,
  tokenWorks,
  usageText,
} from "../src/routes/settings/githubWords";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const BOT = "polvera-org/polvo-bot";
const SITE = "polvera-org/site";
const DOTFILES = "nicolas/dotfiles";

const api = (server: MockServer, path: string, init: RequestInit = {}, space = SPACE.polvera) =>
  server.fetch(`/api/plugins/github${path}`, {
    ...init,
    headers: { "x-space-id": space, "content-type": "application/json" },
  });
const post = (server: MockServer, path: string, body: unknown, method = "POST") =>
  api(server, path, { method, body: JSON.stringify(body) });
const pretend = (server: MockServer, scenario: string) => post(server, "/demo", { scenario });

const faces = (el: ParentNode) => el.querySelectorAll(".polvo-agent-avatar, .polvo-character");
const repoGroup = (name: string) => screen.findByRole("group", { name });

const connection = (over: Partial<GithubConnectionDto>): GithubConnectionDto => ({
  status: "ok",
  message: "",
  login: "polvo-bot",
  userId: 1,
  avatarUrl: null,
  tokenKind: "fine_grained",
  scopes: [],
  missing: [],
  loopMissing: [],
  expiresAt: null,
  tokenPageUrl: "https://github.com/settings/personal-access-tokens/new",
  checkedAt: null,
  ...over,
});

describe("github settings: the rules and the words", () => {
  it("says each token state in words with one tone", () => {
    const now = Date.parse("2026-11-10T12:00:00Z");
    expect(tokenState(connection({ status: "ok" }))).toEqual({ tone: "done", label: "Connected" });
    expect(
      tokenState(connection({ status: "expiring", expiresAt: "2026-11-13T11:00:00Z" }), now),
    ).toEqual({ tone: "needs", label: "Expires in 3 days" });
    expect(tokenState(connection({ status: "insufficient_scopes" })).tone).toBe("needs");
    expect(tokenState(connection({ status: "expired" }))).toEqual({
      tone: "failed",
      label: "Expired",
    });
    expect(tokenState(connection({ status: "invalid" })).label).toBe("Not accepted");
    expect(tokenState(connection({ status: "missing" })).tone).toBe("quiet");
    expect(tokenWorks(connection({ status: "expiring" }))).toBe(true);
    expect(tokenWorks(connection({ status: "expired" }))).toBe(false);
  });

  it("says the review loop waits only while Actions: Read is known to be missing; the token still counts as connected", () => {
    const held = connection({ loopMissing: [{ permission: "actions", access: "read" }] });
    expect(loopWaits(held)).toBe(
      "The review loop is waiting: polvo can't see whether CI ran until the token has Actions: Read.",
    );
    expect(tokenState(held)).toEqual({ tone: "done", label: "Connected" });
    expect(tokenWorks(held)).toBe(true);
    // Never probed, or there: nothing is said.
    expect(loopWaits(connection({}))).toBeNull();
    expect(loopWaits(connection({ scopes: [{ permission: "actions", access: "unknown" }] }))).toBeNull();
  });

  it("maps a run's state to the Reviewer's face, a tone and words", () => {
    expect(runFace("running")).toBe("working");
    expect(runFace("queued")).toBe("working");
    expect(runFace("posted")).toBe("done");
    expect(runFace("fixed")).toBe("done");
    expect(runFace("escalated")).toBe("needs-you");
    expect(runFace("failed")).toBe("failed");
    expect(runFace("skipped")).toBe("idle");
    expect(runTone("escalated")).toBe("needs");
    expect(runLabel({ kind: "fix", state: "fixed" })).toBe("Fix PR opened");
    expect(runLabel({ kind: "review", state: "escalated" })).toBe("Waiting for you");
    expect(findingsText({ minor: 2, needsHuman: 1 })).toBe("2 small things, 1 for you");
    expect(findingsText({ minor: 0, needsHuman: 0 })).toBeNull();
  });

  it("points an escalated run at its automation run", () => {
    const r = {
      state: "escalated",
      links: { automationId: "a", automationRunId: "r" },
    } as unknown as GithubRunDto;
    expect(approvalHref(r)).toBe("/automations/a/runs/r");
    expect(approvalHref({ ...r, state: "posted" })).toBeNull();
  });

  it("finds repos by every word and says when a daily limit is used up", () => {
    const list = [{ fullName: "polvera-org/site" }, { fullName: "nicolas/dotfiles" }];
    expect(filterRepos(list, "  ")).toHaveLength(2);
    expect(filterRepos(list, "POLVERA site")).toEqual([{ fullName: "polvera-org/site" }]);
    const u = { repo: BOT, reviews: 20, reviewsPerDay: 20, fixes: 1, fixesPerDay: 5 };
    expect(usageText(u)).toEqual({ text: "Today's 20 reviews are used. More tomorrow.", full: true });
    expect(usageText({ ...u, reviews: 3 })?.full).toBe(false);
  });

  it("says a repo is paused, or that nothing watches it; else the latest run speaks", () => {
    const watcher = { automationId: "a", name: "Label docs PRs", href: "/automations/a" };
    expect(repoLine({ paused: true, automations: [watcher] })).toMatch(/^Paused\./);
    expect(repoLine({ paused: false, automations: [] })).toMatch(/^No automation watches it\./);
    expect(repoLine({ paused: false, automations: [watcher] })).toBeNull();
  });

  it("offers the mock's scenarios, word for word", () => {
    expect(GITHUB_DEMO_STATES.map((s) => [s.id, s.label])).toEqual(
      GITHUB_SCENARIOS.map((s) => [s.id, s.label]),
    );
  });
});

describe("github settings: the mock speaks the contract", () => {
  it("answers every scenario in the shared shapes", async () => {
    const { server } = renderApp("/", polvera);
    for (const { id } of GITHUB_SCENARIOS) {
      expect((await pretend(server, id)).status).toBe(200);
      const overview = githubOverviewSchema.parse(await (await api(server, "/overview")).json());
      githubLimitsSchema.parse(await (await api(server, "/limits")).json());
      githubRunPageSchema.parse(await (await api(server, "/runs?limit=100")).json());
      const repos = await api(server, "/repos");
      if (tokenWorks(overview.connection)) githubRepoListSchema.parse(await repos.json());
      else expect(repos.status).toBe(409);
    }
  });

  it("has no switches: no repo settings, no reset, no check suggestions", async () => {
    const { server } = renderApp("/", polvera);
    expect((await post(server, `/repos/${BOT}`, { autoReview: true }, "PATCH")).status).toBe(404);
    expect((await post(server, `/repos/${SITE}/automation/reset`, { discardEdits: true })).status).toBe(404);
    expect((await api(server, `/repos/${BOT}/check-suggestions`)).status).toBe(404);
    const list = githubRepoListSchema.parse(await (await api(server, "/repos")).json());
    for (const r of list.items) {
      expect(r).not.toHaveProperty("settings");
      expect(r).not.toHaveProperty("view");
    }
    // The demo's own automations are the owner's, watching their repo.
    expect(list.items.find((r) => r.fullName === SITE)!.automations.map((a) => a.name)).toEqual([
      "Label docs PRs",
    ]);
  });

  it("connecting installs nothing: the repos come with no automation on them", async () => {
    const { server } = renderApp("/", polvera);
    const automations = async () =>
      (
        (await (
          await server.fetch("/api/automations", { headers: { "x-space-id": SPACE.polvera } })
        ).json()) as { items: { id: string }[] }
      ).items.map((a) => a.id);
    await pretend(server, "no_token");
    const before = await automations();
    const ok = await post(server, "/connection", { token: "github_pat_11ABCDEFG0123456789_x" });
    expect(githubConnectionSchema.parse(await ok.json()).status).toBe("ok");
    expect(await automations()).toEqual(before);
    const list = githubRepoListSchema.parse(await (await api(server, "/repos")).json());
    expect(list.items.length).toBeGreaterThan(0);
    for (const r of list.items) expect(r.automations).toEqual([]);
  });

  it("pauses a repo and resumes it", async () => {
    const { server } = renderApp("/", polvera);
    const paused = githubRepoSchema.parse(
      await (await post(server, `/repos/${BOT}/pause`, { paused: true })).json(),
    );
    expect(paused.paused).toBe(true);
    const back = githubRepoSchema.parse(
      await (await post(server, `/repos/${BOT}/pause`, { paused: false })).json(),
    );
    expect(back.paused).toBe(false);
  });

  it("checks a token before saving it", async () => {
    const { server } = renderApp("/", polvera);
    await pretend(server, "no_token");
    const wrong = await post(server, "/connection", { token: "xoxb-1234567890123456789012" });
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error.details.issues[0].key).toBe("token");
    const ok = await post(server, "/connection", { token: "github_pat_11ABCDEFG0123456789_x" });
    expect(githubConnectionSchema.parse(await ok.json()).status).toBe("ok");
  });

  it("asks for the plugin to be switched on first", async () => {
    const { server } = renderApp("/", polvera);
    expect((await api(server, "/overview", {}, SPACE.cobu)).status).toBe(409);
  });
});

describe("github settings: the screen", () => {
  it("has no row in Settings, and stays open at its own address", async () => {
    renderApp("/settings", polvera);
    // Settings home and its sidebar both list the rows; neither has GitHub.
    expect((await screen.findAllByRole("link", { name: /^AI connection/ })).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("link", { name: /^GitHub/ })).toEqual([]);
    expect(document.querySelector('a[href="/settings/github"]')).toBeNull();
  });

  it("opens at /settings/github with the bot and the repos", async () => {
    renderApp("/settings/github", polvera);
    expect(await screen.findByRole("heading", { level: 1, name: "GitHub" })).toBeInTheDocument();
    expect(await screen.findByText("polvo-bot")).toBeInTheDocument();
  });

  it("lists each repo with the automations that watch it, and no switch to install one", async () => {
    renderApp("/settings/github", polvera);
    const bot = await repoGroup(BOT);
    expect(within(bot).getByLabelText("Private")).toBeInTheDocument();
    const watcher = within(bot).getByRole("link", { name: "Thank new pull requests" });
    expect(watcher.getAttribute("href")).toMatch(/^\/automations\/[0-9a-f-]{36}$/);
    expect(within(bot).getByRole("button", { name: `Pause ${BOT}` })).toBeInTheDocument();
    const dot = await repoGroup(DOTFILES);
    expect(within(dot).getByText(/^No automation watches it\./)).toBeInTheDocument();
    expect(within(dot).queryByRole("button")).toBeNull();
    // Nothing on the screen switches an automation on, picks a fix mode or a program.
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.getByRole("switch", { name: /Pause everything/ })).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText(/Auto review|Custom automation/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Advanced/ })).toBeNull();
  });

  it("pauses one repo from its row, and resumes it", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    const bot = await repoGroup(BOT);
    await user.click(within(bot).getByRole("button", { name: `Pause ${BOT}` }));
    expect(await within(bot).findByText(/^Paused\./)).toBeInTheDocument();
    await user.click(within(bot).getByRole("button", { name: `Resume ${BOT}` }));
    await waitFor(() => expect(within(bot).queryByText(/^Paused\./)).toBeNull());
  });

  it("walks through setting up a token, with no face on it", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Not connected" }));
    const section = await screen.findByRole("region", { name: "Connect a bot account" });
    expect(faces(section)).toHaveLength(0);
    expect(
      within(section).getByRole("link", { name: /Open GitHub's token page/ }).getAttribute("href"),
    ).toMatch(/^https:\/\/github\.com\//);
    expect(within(section).getByText("Contents")).toBeInTheDocument();
    await user.type(within(section).getByLabelText("Bot account token"), "nope-not-a-token-at-all");
    await user.click(within(section).getByRole("button", { name: "Connect" }));
    expect(await within(section).findByText(/doesn't look like a GitHub token/)).toBeInTheDocument();
    const field = within(section).getByLabelText("Bot account token");
    await user.clear(field);
    await user.type(field, "github_pat_11ABCDEFG0123456789_x");
    await user.click(within(section).getByRole("button", { name: "Connect" }));
    // Connected: the repos, with nothing installed on them.
    const bot = await repoGroup(BOT);
    expect(within(bot).getByText(/^No automation watches it\./)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Thank new pull requests" })).toBeNull();
  });

  it("says when the token expires soon, ran out or misses a permission", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Token expires soon" }));
    expect(await screen.findByText("Expires in 3 days")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Token misses a permission" }));
    expect(await screen.findByText("Missing a permission")).toBeInTheDocument();
    expect(await screen.findByText(/set Contents to Read and write/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Token expired" }));
    expect(await screen.findByText("Expired")).toBeInTheDocument();
    // With no working token the repos go, and the paste field is there at once.
    await waitFor(() => expect(screen.queryByRole("group", { name: BOT })).toBeNull());
    expect(screen.getByLabelText("Bot account token")).toBeInTheDocument();
  });

  it("says the review loop waits for Actions: Read, on a token that is still connected, with no face", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    // A token with the permission says nothing about the loop.
    expect(screen.queryByText(LOOP_WAITS)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Review loop waits for Actions: Read" }));
    const line = await screen.findByText(LOOP_WAITS);
    const row = line.closest(".gh-conn") as HTMLElement;
    expect(within(row).getByText("Connected")).toBeInTheDocument();
    expect(within(row).queryByText("Missing a permission")).toBeNull();
    expect(within(row).getByText("On GitHub, give the token Actions: Read, then check again.")).toBeInTheDocument();
    expect(faces(row)).toHaveLength(0);
    // The token works: the repositories stay.
    expect(await repoGroup(BOT)).toBeInTheDocument();
  });

  it("disconnects after asking, with no face on the question", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await user.click(await screen.findByRole("button", { name: "Disconnect…" }));
    const dialog = await screen.findByRole("dialog");
    expect(faces(dialog)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("region", { name: "Connect a bot account" })).toBeInTheDocument();
  });

  it("says an escalated run waits for you and where to answer", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "A run needs you" }));
    const answer = await screen.findByRole("link", { name: "Answer it in the automation's run" });
    expect(answer.getAttribute("href")).toMatch(/^\/automations\/[0-9a-f-]{36}\/runs\/[0-9a-f-]{36}$/);
    expect(screen.getAllByText("2 small things, 1 for you").length).toBeGreaterThan(0);
  });

  it("says when a daily limit is reached", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Daily limit reached" }));
    const bot = await repoGroup(BOT);
    expect(await within(bot).findByText("Today's 20 reviews are used. More tomorrow.")).toBeInTheDocument();
  });

  it("searches when there are many repos, and pages the activity", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    await screen.findByText("polvo-bot");
    expect(screen.queryByRole("searchbox", { name: "Find a repository" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Show older" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show older" })).toBeNull());
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Connected, 14 repos" }));
    const search = await screen.findByRole("searchbox", { name: "Find a repository" });
    await user.type(search, "talks");
    await waitFor(() => expect(screen.queryByRole("group", { name: BOT })).toBeNull());
    expect(screen.getByRole("group", { name: "nicolas/talks" })).toBeInTheDocument();
  });

  it("asks to switch the plugin on where it is off", async () => {
    renderApp("/settings/github", { spaceId: SPACE.cobu });
    expect(await screen.findByText("The GitHub plugin is switched off")).toBeInTheDocument();
  });
});
