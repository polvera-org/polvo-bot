import {
  githubCheckSuggestionsSchema,
  githubConnectionSchema,
  githubLimitsSchema,
  githubOverviewSchema,
  githubRepoListSchema,
  githubRepoSchema,
  githubRunPageSchema,
  type GithubConnectionDto,
  type GithubRepoDto,
  type GithubRunDto,
} from "@polvo/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { githubRepoSettingsDefaults } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import type { MockServer } from "../src/mock";
import { GITHUB_SCENARIOS } from "../src/mock/fixtures/github";
import { SPACE } from "../src/mock/fixtures/ids";
import { GITHUB_DEMO_STATES } from "../src/routes/settings/GithubSettings";
import {
  INSIDERS_ANSWER,
  NEEDS_CHECKS,
  ONLY_LABEL_HINT,
  onlyLabelLine,
  PRIVATE_MEMBERS,
  approvalHref,
  autoFixBlocked,
  checkLimit,
  filterRepos,
  findingsText,
  fixModeText,
  fixModesBlocked,
  repoAdvancedChanged,
  SAME_REPO_LINE,
  LOOP_WAITS,
  loopWaits,
  parseChecks,
  parseLogins,
  runFace,
  runLabel,
  runTone,
  tokenState,
  tokenWorks,
  usageText,
} from "../src/routes/settings/githubWords";
import { reviewPrograms } from "../src/routes/settings/GithubRepos";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { mountApp, renderApp, startMockServer } from "./helpers";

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

const errorOf = async (r: Response) =>
  ((await r.json()) as { error: { message: string; details?: { issues: { key: string }[] } } }).error;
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

const repo = (over: Partial<GithubRepoDto["settings"]>, rest: Partial<GithubRepoDto> = {}) => ({
  canPush: true,
  archived: false,
  settings: {
    autoReview: false,
    autoFix: false,
    fixMode: "off" as const,
    paused: false,
    harness: "claude" as const,
    reviewsPerDay: 20,
    fixesPerDay: 5,
    checks: [],
    answerers: [],
    landFixes: "never" as const,
    checksMode: "ci" as const,
    onlyLabel: "",
    ...over,
  },
  ...rest,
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

  it("keeps Auto fix off until Auto review is on and the bot can push", () => {
    expect(autoFixBlocked(repo({ autoReview: false }))).toBe("Turn on Auto review first.");
    expect(autoFixBlocked(repo({ autoReview: true }, { canPush: false }))).toMatch(/only read/);
    expect(
      autoFixBlocked(
        repo({ autoReview: true }),
        connection({ missing: [{ permission: "contents", access: "write" }] }),
      ),
    ).toMatch(/Contents: Read and write/);
    expect(autoFixBlocked(repo({ autoReview: true }, { archived: true }))).toMatch(/archived/);
    expect(autoFixBlocked(repo({ autoReview: true }))).toBeNull();
  });

  it("greys out each fix mode with its reason: Everything it can also needs a check", () => {
    expect(fixModesBlocked(repo({ autoReview: false }))).toEqual({
      off: null,
      small: "Turn on Auto review first.",
      all: "Turn on Auto review first.",
    });
    expect(fixModesBlocked(repo({ autoReview: true }))).toEqual({ off: null, small: null, all: NEEDS_CHECKS });
    expect(fixModesBlocked(repo({ autoReview: true, checks: ["pnpm test"] }))).toEqual({
      off: null,
      small: null,
      all: null,
    });
    expect(fixModesBlocked(repo({ autoReview: true, checks: ["pnpm test"] }, { canPush: false })).all).toMatch(
      /only read/,
    );
  });

  it("reads the Checks and answerers fields as typed", () => {
    expect(parseChecks("  pnpm lint \n\n pnpm test\n")).toEqual({ value: ["pnpm lint", "pnpm test"] });
    expect(parseChecks("")).toEqual({ value: [] });
    expect(parseChecks("a\nb\nc\nd\ne\nf")).toHaveProperty("error");
    expect(parseChecks("x".repeat(201))).toHaveProperty("error");
    expect(parseLogins("@nicolas, ana-lima\nbob")).toEqual({ value: ["nicolas", "ana-lima", "bob"] });
    expect(parseLogins("  ")).toEqual({ value: [] });
    expect(parseLogins("not a/login")).toEqual({ error: "“a/login” isn't a GitHub login." });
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

  it("finds repos by every word, checks limits and says when one is used up", () => {
    const list = [{ fullName: "polvera-org/site" }, { fullName: "nicolas/dotfiles" }];
    expect(filterRepos(list, "  ")).toHaveLength(2);
    expect(filterRepos(list, "POLVERA site")).toEqual([{ fullName: "polvera-org/site" }]);
    expect(checkLimit("20", "reviewsPerDay")).toEqual({ value: 20 });
    expect(checkLimit("501", "reviewsPerDay")).toHaveProperty("error");
    expect(checkLimit("2.5", "fixesPerDay")).toHaveProperty("error");
    expect(checkLimit("", "fixesPerDay")).toHaveProperty("error");
    const u = { repo: BOT, reviews: 20, reviewsPerDay: 20, fixes: 1, fixesPerDay: 5 };
    expect(usageText(u)).toEqual({ text: "Today's 20 reviews are used. More tomorrow.", full: true });
    expect(usageText({ ...u, reviews: 3 })?.full).toBe(false);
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

  it("refuses Auto fix without Auto review, and switches a custom repo only through reset", async () => {
    const { server } = renderApp("/", polvera);
    const bad = await post(server, `/repos/${DOTFILES}`, { autoReview: false, autoFix: true }, "PATCH");
    expect(bad.status).toBe(400);
    // Review off takes fix off with it.
    const off = githubRepoSchema.parse(
      await (await post(server, `/repos/${BOT}`, { autoReview: false }, "PATCH")).json(),
    );
    expect(off.settings).toMatchObject({ autoReview: false, autoFix: false });
    expect(off.automation).toBeNull();
    // The bot can only read dotfiles: fix is refused even with review on.
    expect((await post(server, `/repos/${DOTFILES}`, { autoReview: true }, "PATCH")).status).toBe(200);
    expect((await post(server, `/repos/${DOTFILES}`, { autoFix: true }, "PATCH")).status).toBe(409);
    // site's automation was edited by hand.
    expect((await post(server, `/repos/${SITE}`, { autoReview: false }, "PATCH")).status).toBe(409);
    expect((await post(server, `/repos/${SITE}/automation/reset`, {})).status).toBe(400);
    const reset = githubRepoSchema.parse(
      await (await post(server, `/repos/${SITE}/automation/reset`, { discardEdits: true })).json(),
    );
    expect(reset.view).toBe("switches");
  });

  it("switches fix modes as the real API does: a check first, then the other automation goes off", async () => {
    const { server } = renderApp("/", polvera);
    const patch = (body: unknown) => post(server, `/repos/${BOT}`, body, "PATCH");
    const list = githubRepoListSchema.parse(await (await api(server, "/repos")).json());
    const before = list.items.find((r) => r.fullName === BOT)!;
    expect(before.settings).toMatchObject({ fixMode: "small", autoFix: true });
    expect(before.automation?.sourceKey).toBe("github/review-fix-prs");

    expect((await patch({ checks: [] })).status).toBe(200);
    const refused = await patch({ fixMode: "all" });
    expect(refused.status).toBe(409);
    expect((await errorOf(refused)).message).toMatch(/at least one check/);

    const all = githubRepoSchema.parse(await (await patch({ fixMode: "all", checks: ["pnpm test"], answerers: ["nicolas"] })).json());
    expect(all.settings).toMatchObject({ fixMode: "all", autoFix: true, answerers: [{ id: 1001, login: "nicolas" }] });
    expect(all.automation).toMatchObject({ enabled: true, sourceKey: "github/review-resolve-prs" });
    const yolo = githubRepoSchema.parse(await (await patch({ landFixes: "same_repo" })).json());
    expect(yolo.settings).toMatchObject({ fixMode: "all", landFixes: "same_repo" });
    expect(yolo.settings.checksMode).toBe("ci");
    const sandboxed = githubRepoSchema.parse(await (await patch({ checksMode: "sandbox" })).json());
    expect(sandboxed.settings.checksMode).toBe("sandbox");
    const smallId = before.automation!.automationId;
    const small = (await (await server.fetch(`/api/automations/${smallId}`, { headers: { "x-space-id": SPACE.polvera } })).json()) as { enabled: boolean };
    expect(small.enabled).toBe(false);

    const unknown = await patch({ answerers: ["nobody-x"] });
    expect(unknown.status).toBe(400);
    expect((await errorOf(unknown)).details?.issues[0]).toMatchObject({ key: "answerers" });

    const suggested = githubCheckSuggestionsSchema.parse(await (await api(server, `/repos/${BOT}/check-suggestions`)).json());
    expect(suggested.commands).toContain("pnpm lint");

    const back = githubRepoSchema.parse(await (await patch({ fixMode: "small" })).json());
    expect(back.automation).toMatchObject({ automationId: smallId, enabled: true });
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

describe("github settings: what Advanced hides is never out of sight", () => {
  const all = { ...githubRepoSettingsDefaults, autoReview: true, fixMode: "all" as const, checks: ["pnpm test"] };

  it("counts where fixes land, what gates them and the daily limits, against their defaults", () => {
    expect(repoAdvancedChanged(all)).toBe(0);
    // Stored `never` and `own_prs` land the same: neither is a change.
    expect(repoAdvancedChanged({ ...all, landFixes: "own_prs" })).toBe(0);
    expect(repoAdvancedChanged({ ...all, landFixes: "same_repo" })).toBe(1);
    expect(repoAdvancedChanged({ ...all, landFixes: "same_repo", checksMode: "sandbox" })).toBe(2);
    expect(repoAdvancedChanged({ ...all, reviewsPerDay: all.reviewsPerDay + 1 })).toBe(1);
    // A label filter counts under any fix mode (#235).
    expect(repoAdvancedChanged({ ...all, onlyLabel: "auto-review" })).toBe(1);
    expect(repoAdvancedChanged({ ...all, fixMode: "off", onlyLabel: "auto-review" })).toBe(1);
    // Landing and gating apply to Everything it can only.
    expect(
      repoAdvancedChanged({ ...all, fixMode: "small", landFixes: "same_repo", checksMode: "sandbox" }),
    ).toBe(0);
  });

  it("the visible words agree with where fixes land and what gates them", () => {
    expect(fixModeText(all)).toMatch(/On pull requests polvo opened/);
    expect(fixModeText(all)).toMatch(/judged by GitHub CI/);
    expect(fixModeText(all)).not.toMatch(/sandbox/);
    const yolo = fixModeText({ ...all, landFixes: "same_repo", checksMode: "sandbox" });
    expect(yolo).toMatch(/any pull request in this repository, yours too/);
    expect(yolo).not.toMatch(/On pull requests polvo opened/);
    expect(yolo).toMatch(/passes your checks in polvo's sandbox/);
    expect(yolo).not.toMatch(/GitHub CI/);
    expect(fixModeText({ ...all, fixMode: "small" })).toMatch(/^Opens a small pull request/);
  });

  it("with fixes committed onto any PR's branch, says so while Advanced is closed", async () => {
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    const patch = (body: unknown) => post(server, `/repos/${BOT}`, body, "PATCH");
    expect((await patch({ fixMode: "all", checks: ["pnpm test"] })).status).toBe(200);
    expect((await patch({ landFixes: "same_repo", checksMode: "sandbox" })).status).toBe(200);
    mountApp("/settings/github");
    const bot = await repoGroup(BOT);
    expect(await within(bot).findByText(SAME_REPO_LINE)).toBeInTheDocument();
    // Closed: the setting itself is not on the page, the line and the count are.
    expect(within(bot).queryByRole("combobox", { name: new RegExp(`^Fixes go onto for ${BOT}`) })).toBeNull();
    expect(within(bot).getByRole("button", { name: "Advanced · 2 changed" })).toBeInTheDocument();
    expect(within(bot).queryByText(/On pull requests polvo opened/)).toBeNull();
  });
});

describe("github settings: only pull requests with a label (#235)", () => {
  it("says the filter in words, or nothing when every pull request is reviewed", () => {
    expect(onlyLabelLine({ autoReview: true, onlyLabel: "" })).toBeNull();
    expect(onlyLabelLine({ autoReview: false, onlyLabel: "auto-review" })).toBeNull();
    expect(onlyLabelLine({ autoReview: true, onlyLabel: "auto-review" })).toBe(
      "Reviews only pull requests labelled “auto-review”.",
    );
  });

  it("shows the saved label under Advanced, says it while Advanced is closed, and saves a new one", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    expect((await post(server, `/repos/${BOT}`, { onlyLabel: "auto-review" }, "PATCH")).status).toBe(200);
    mountApp("/settings/github");
    const bot = await repoGroup(BOT);
    // Closed: the line says it; the field waits under Advanced.
    expect(await within(bot).findByText("Reviews only pull requests labelled “auto-review”.")).toBeInTheDocument();
    const name = new RegExp(`^Only pull requests labelled for ${BOT}`);
    expect(within(bot).queryByRole("textbox", { name })).toBeNull();
    await user.click(within(bot).getByRole("button", { name: /^Advanced/ }));
    const field = within(bot).getByRole("textbox", { name });
    expect(field).toHaveValue("auto-review");
    expect(within(bot).getByText(ONLY_LABEL_HINT)).toBeInTheDocument();
    const save = within(bot).getByRole("button", { name: "Save label" });
    expect(save).toBeDisabled();

    await user.clear(field);
    await user.type(field, "needs-review");
    await user.click(save);
    await waitFor(async () => {
      const list = githubRepoListSchema.parse(await (await api(server, "/repos")).json());
      expect(list.items.find((r) => r.fullName === BOT)!.settings.onlyLabel).toBe("needs-review");
    });
    expect(await within(bot).findByText("Reviews only pull requests labelled “needs-review”.")).toBeInTheDocument();
    expect(within(bot).getByRole("textbox", { name })).toHaveValue("needs-review");

    // Emptied: every pull request again, and the line goes.
    await user.clear(within(bot).getByRole("textbox", { name }));
    await user.click(within(bot).getByRole("button", { name: "Save label" }));
    await waitFor(() => expect(within(bot).queryByText(/Reviews only pull requests labelled/)).toBeNull());
  });

  it("refuses a label longer than GitHub's, without saving", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    mountApp("/settings/github");
    const bot = await repoGroup(BOT);
    await user.click(within(bot).getByRole("button", { name: /^Advanced/ }));
    const field = within(bot).getByRole("textbox", { name: new RegExp(`^Only pull requests labelled for ${BOT}`) });
    await user.type(field, "x".repeat(51));
    await user.click(within(bot).getByRole("button", { name: "Save label" }));
    expect(await within(bot).findByText("A label is at most 50 characters.")).toBeInTheDocument();
    const list = githubRepoListSchema.parse(await (await api(server, "/repos")).json());
    expect(list.items.find((r) => r.fullName === BOT)!.settings.onlyLabel).toBe("");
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

  it("shows the bot, the repos and the toggle rules", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    expect(await screen.findByText("polvo-bot")).toBeInTheDocument();
    const bot = await repoGroup(BOT);
    expect(within(bot).getByRole("switch", { name: `Auto review for ${BOT}` })).toBeChecked();
    expect(within(bot).getByRole("combobox", { name: new RegExp(`^Fixes for ${BOT}`) })).toHaveTextContent(
      "Small things",
    );
    expect(within(bot).getByLabelText("Private")).toBeInTheDocument();
    expect(within(bot).getByText(/forks get a review only/)).toBeInTheDocument();

    const dot = await repoGroup(DOTFILES);
    const fix = within(dot).getByRole("combobox", { name: new RegExp(`^Fixes for ${DOTFILES}`) });
    expect(fix).toBeDisabled();
    expect(within(dot).getByText("Turn on Auto review first.")).toBeInTheDocument();
    await user.click(within(dot).getByRole("switch", { name: `Auto review for ${DOTFILES}` }));
    await waitFor(() =>
      expect(
        within(dot).getByRole("switch", { name: `Auto review for ${DOTFILES}` }),
      ).toBeChecked(),
    );
    // Review is on now, but the bot can only read this repo: both fix modes stay greyed, saying why.
    expect(await within(dot).findByText(/can only read this repository/)).toBeInTheDocument();
    await user.click(within(dot).getByRole("combobox", { name: new RegExp(`^Fixes for ${DOTFILES}`) }));
    expect(await screen.findByRole("option", { name: "Small things" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: "Everything it can" })).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    // The program picker is the kit's, never a native select.
    expect(within(dot).getByRole("combobox", { name: `Runs on for ${DOTFILES}` })).toBeInTheDocument();
    expect(document.querySelector("select")).toBeNull();
  });

  it("picks Everything it can only with a check, adds suggested checks, and names who may answer", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    const bot = await repoGroup(BOT);
    // Fixes stay in view; where they land, the checks and who may answer wait under Advanced.
    expect(within(bot).queryByRole("textbox", { name: new RegExp(`^Checks for ${BOT}`) })).toBeNull();
    await user.click(within(bot).getByRole("button", { name: /^Advanced/ }));
    const checks = within(bot).getByRole("textbox", { name: new RegExp(`^Checks for ${BOT}`) });
    expect(checks).toHaveValue("pnpm turbo run build");

    // Without a check, Everything it can is greyed out and the reason is written.
    await user.clear(checks);
    await user.click(within(bot).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(bot).getByText(/Everything it can: Add at least one check first/)).toBeInTheDocument());
    await user.click(within(bot).getByRole("combobox", { name: new RegExp(`^Fixes for ${BOT}`) }));
    expect(await screen.findByRole("option", { name: "Everything it can" })).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");

    // The repo's own scripts are offered; a pick fills the field, saving adds it.
    await user.click(await within(bot).findByRole("button", { name: "Add pnpm lint" }));
    await user.click(within(bot).getByRole("button", { name: "Add pnpm test" }));
    expect(within(bot).getByRole("textbox", { name: new RegExp(`^Checks for ${BOT}`) })).toHaveValue("pnpm lint\npnpm test");
    await user.click(within(bot).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(bot).queryByText(/Everything it can: /)).toBeNull());

    await user.click(within(bot).getByRole("combobox", { name: new RegExp(`^Fixes for ${BOT}`) }));
    await user.click(await screen.findByRole("option", { name: "Everything it can" }));
    expect(await within(bot).findByText(/answer there and resolve the thread/)).toBeInTheDocument();

    // What gates a fix before it lands: GitHub CI, or polvo's sandbox. The kit's select.
    const gate = await within(bot).findByRole("combobox", { name: new RegExp(`^Checks before landing for ${BOT}`) });
    expect(within(bot).getByText(/GitHub CI on the pull request decides/)).toBeInTheDocument();
    await user.click(gate);
    await user.click(await screen.findByRole("option", { name: "Polvo sandbox" }));
    expect(await within(bot).findByText(/polvo runs your checks in its own sandbox/)).toBeInTheDocument();

    // Empty answerers: the repository's people, said plainly, with the stricter option named, and
    // what to do for a member GitHub does not show as one (#116).
    const who = await within(bot).findByRole("textbox", { name: new RegExp(`^Who may answer for ${BOT}`) });
    expect(within(bot).getByText(INSIDERS_ANSWER)).toBeInTheDocument();
    expect(within(bot).getByText(/For a stricter rule, list the GitHub accounts/)).toBeInTheDocument();
    expect(within(bot).getByText(PRIVATE_MEMBERS)).toBeInTheDocument();
    expect(PRIVATE_MEMBERS).toMatch(/membership is private/);
    await user.type(who, "nobody-x");
    expect(within(bot).queryByText(INSIDERS_ANSWER)).toBeNull();
    await user.click(within(bot).getByRole("button", { name: "Save" }));
    expect(await within(bot).findByText(/GitHub has no user called nobody-x/)).toBeInTheDocument();
    await user.clear(who);
    await user.type(who, "@nicolas");
    await user.click(within(bot).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(within(bot).getByRole("textbox", { name: new RegExp(`^Who may answer for ${BOT}`) })).toHaveValue("nicolas"),
    );
    expect(within(bot).queryByText(/GitHub has no user called/)).toBeNull();
    expect(document.querySelector("select")).toBeNull();
  });

  it("shows a custom automation with links instead of switches, and resets it after asking", async () => {
    const user = userEvent.setup();
    renderApp("/settings/github", polvera);
    const site = await repoGroup(SITE);
    expect(within(site).getByText("Custom automation")).toBeInTheDocument();
    expect(within(site).queryByRole("switch")).toBeNull();
    const open = within(site).getByRole("link", { name: "Open it in Automations" });
    expect(open.getAttribute("href")).toMatch(/^\/automations\/[0-9a-f-]{36}$/);
    expect(within(site).getByRole("link", { name: "Label docs PRs" })).toBeInTheDocument();

    await user.click(within(site).getByRole("button", { name: "Reset…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/edits .* are lost/);
    expect(faces(dialog)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Reset and lose my edits" }));
    expect(
      await within(site).findByRole("switch", { name: `Auto review for ${SITE}` }),
    ).toBeChecked();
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
    expect(await repoGroup(BOT)).toBeInTheDocument();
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

describe("github settings: the program a repo's Reviewer runs on", () => {
  const harness = (id: string, name: string, untrusted?: boolean) => ({
    id,
    name,
    pluginId: id,
    models: [],
    reportsCost: false,
    ...(untrusted === undefined ? {} : { untrusted }),
  });

  it("offers only programs that can work on code polvo does not trust; the saved one is never dropped", () => {
    const on = [harness("claude", "Claude Code", true), harness("codex", "Codex"), harness("cursor", "Cursor", false)];
    expect(reviewPrograms(on, "claude")).toEqual({
      options: [{ value: "claude", label: "Claude Code" }],
      currentOk: true,
    });
    // Saved before the rule, or its plugin went off: still shown, by its name when known.
    expect(reviewPrograms(on, "cursor")).toEqual({
      options: [
        { value: "claude", label: "Claude Code" },
        { value: "cursor", label: "Cursor" },
      ],
      currentOk: false,
    });
    expect(reviewPrograms([], "gone").options).toEqual([{ value: "gone", label: "gone" }]);
  });

  it("the picker lists the live programs: Codex switched on is not offered, Claude is", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    await server.fetch("/api/plugins/codex", {
      method: "PATCH",
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    const live = (await (
      await server.fetch("/api/harnesses", { headers: { "x-space-id": SPACE.polvera } })
    ).json()) as { items: { id: string; untrusted?: boolean }[] };
    expect(live.items.map((h) => [h.id, h.untrusted === true])).toEqual([
      ["claude", true],
      ["codex", false],
    ]);

    mountApp("/settings/github");
    const bot = await repoGroup(BOT);
    const runsOn = await within(bot).findByRole("combobox", { name: `Runs on for ${BOT}` });
    await waitFor(() => expect(runsOn).toHaveTextContent("Claude"));
    await user.click(runsOn);
    const options = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Claude"]);
    expect(within(bot).getByText("The program the Reviewer thinks with.")).toBeInTheDocument();
  });
});

