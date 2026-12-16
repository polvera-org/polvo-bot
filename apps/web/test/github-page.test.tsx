// The GitHub place (#625): its own icon on the strip and in the phone drawer, the one GitHub entry
// of the app. It shows the bot account's connection and the repositories the token reaches, and
// nothing else: no pull requests, no issues, no automations, no activity.
import {
  githubConnectionSchema,
  githubLimitsSchema,
  githubOverviewSchema,
  githubRepoListSchema,
  githubRepoSchema,
  githubRunPageSchema,
  type GithubConnectionDto,
} from "@polvo/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ALL_DESTINATIONS } from "../src/layout/destinations";
import { PLACES } from "../src/layout/places";
import type { MockServer } from "../src/mock";
import { GITHUB_SCENARIOS } from "../src/mock/fixtures/github";
import { SPACE } from "../src/mock/fixtures/ids";
import { GITHUB_DEMO_STATES } from "../src/routes/github/GithubPage";
import {
  filterRepos,
  LOOP_WAITS,
  loopWaits,
  tokenState,
  tokenWorks,
} from "../src/routes/github/githubWords";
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

const faces = (el: ParentNode) => el.querySelectorAll(".polvo-agent-avatar, .polvo-character");
const repoGroup = (name: string) => screen.findByRole("group", { name });
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;
const strip = () => screen.findByRole("navigation", { name: "Main" }, { timeout: 3000 });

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

describe("github: the rules and the words", () => {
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
    expect(
      loopWaits(connection({ scopes: [{ permission: "actions", access: "unknown" }] })),
    ).toBeNull();
  });

  it("finds repos by every word", () => {
    const list = [{ fullName: "polvera-org/site" }, { fullName: "nicolas/dotfiles" }];
    expect(filterRepos(list, "  ")).toHaveLength(2);
    expect(filterRepos(list, "POLVERA site")).toEqual([{ fullName: "polvera-org/site" }]);
  });

  it("offers the mock's scenarios, word for word", () => {
    expect(GITHUB_DEMO_STATES.map((s) => [s.id, s.label])).toEqual(
      GITHUB_SCENARIOS.map((s) => [s.id, s.label]),
    );
  });
});

describe("github: the mock speaks the contract", () => {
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
    expect(
      (await post(server, `/repos/${SITE}/automation/reset`, { discardEdits: true })).status,
    ).toBe(404);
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

describe("github: a place of its own", () => {
  it("is on the strip, after Folders and before Settings, and opens /github", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", polvera);
    const nav = within(await strip());
    const link = nav.getByRole("link", { name: "GitHub" });
    expect(link).toHaveAttribute("href", "/github");
    expect(link).toHaveAttribute("data-place", "github");
    const order = nav.getAllByRole("link").map((a) => a.getAttribute("data-place"));
    expect(order.slice(-3)).toEqual(["folders", "github", "settings"]);
    await user.click(link);
    expect(path(router)).toBe("/github");
    expect(await screen.findByRole("heading", { level: 1, name: "GitHub" })).toBeInTheDocument();
    expect(within(await strip()).getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // A place's own page: the strip is the way across, so no back arrow.
    expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
    expect(await repoGroup(BOT)).toBeInTheDocument();
  });

  it("is in the phone's drawer, and opens /github from there", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/", { ...polvera, viewport: "phone", resume: false });
    await user.click(
      (await screen.findAllByRole("button", { name: /^Open navigation/ }, { timeout: 3000 }))[0]!,
    );
    const link = within(await strip()).getByRole("link", { name: "GitHub" });
    await user.click(link);
    expect(path(router)).toBe("/github");
    expect(await repoGroup(BOT)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull());
  });

  it("is the only GitHub entry: none in Settings, its sidebar or the jump sheet's pages", async () => {
    expect(PLACES.filter((p) => p.to === "/github")).toHaveLength(1);
    expect(
      ALL_DESTINATIONS.filter((d) => /github/i.test(d.label) || d.to.includes("github")),
    ).toEqual([]);
    renderApp("/settings", polvera);
    expect((await screen.findAllByRole("link", { name: /^AI connection/ })).length).toBeGreaterThan(
      0,
    );
    const nav = within(await strip());
    // The strip's own icon is the one link to GitHub on the screen.
    expect(screen.getAllByRole("link", { name: /^GitHub/ })).toEqual([
      nav.getByRole("link", { name: "GitHub" }),
    ]);
    expect(document.querySelector('a[href="/settings/github"]')).toBeNull();
  });

  it("sends the old /settings/github address to /github", async () => {
    const { router } = renderApp("/settings/github", polvera);
    await waitFor(() => expect(path(router)).toBe("/github"));
    expect(await screen.findByRole("heading", { level: 1, name: "GitHub" })).toBeInTheDocument();
    expect(within(await strip()).getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});

describe("github: the page", () => {
  it("lists the connected repositories: name, private or public, and nothing about their work", async () => {
    renderApp("/github", polvera);
    expect(await screen.findByText("polvo-bot")).toBeInTheDocument();
    const repos = await screen.findByRole("region", { name: "Repositories" });
    const bot = await repoGroup(BOT);
    expect(within(bot).getByText("Private")).toBeInTheDocument();
    expect(within(bot).getByRole("link", { name: new RegExp(BOT) })).toHaveAttribute(
      "href",
      `https://github.com/${BOT}`,
    );
    expect(within(await repoGroup(SITE)).queryByText("Private")).toBeNull();
    expect(within(await repoGroup(DOTFILES)).getByText(/Read only/)).toBeInTheDocument();
    expect(within(repos).getAllByRole("group")).toHaveLength(3);
    // No pull requests, issues, automations or activity anywhere on the page.
    const stage = screen.getByRole("main");
    expect(within(stage).queryByRole("region", { name: "Recent activity" })).toBeNull();
    expect(within(stage).queryByRole("link", { name: "Thank new pull requests" })).toBeNull();
    expect(stage.querySelector('a[href^="/automations"]')).toBeNull();
    expect(within(stage).queryByText(/Watched by|No automation watches it|#\d+/)).toBeNull();
    expect(within(stage).queryByRole("switch")).toBeNull();
    expect(within(stage).queryByRole("button", { name: /^Pause/ })).toBeNull();
    expect(within(stage).queryByRole("button", { name: "Show older" })).toBeNull();
    expect(faces(repos)).toHaveLength(0);
  });

  it("marks an archived repository, and finds one by name when there are many", async () => {
    const user = userEvent.setup();
    renderApp("/github", polvera);
    await screen.findByText("polvo-bot");
    expect(screen.queryByRole("searchbox", { name: "Find a repository" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Connected, 14 repos" }));
    const moodboard = await repoGroup("polvera-org/moodboard");
    expect(within(moodboard).getByText("Archived")).toBeInTheDocument();
    const search = await screen.findByRole("searchbox", { name: "Find a repository" });
    await user.type(search, "talks");
    await waitFor(() => expect(screen.queryByRole("group", { name: BOT })).toBeNull());
    expect(screen.getByRole("group", { name: "nicolas/talks" })).toBeInTheDocument();
  });

  it("not connected: the setup guide and the paste field, no repositories, no face", async () => {
    const user = userEvent.setup();
    renderApp("/github", polvera);
    await screen.findByText("polvo-bot");
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Not connected" }));
    const section = await screen.findByRole("region", { name: "Connect a bot account" });
    expect(screen.queryByRole("region", { name: "Repositories" })).toBeNull();
    expect(faces(section)).toHaveLength(0);
    expect(
      within(section)
        .getByRole("link", { name: /Open GitHub's token page/ })
        .getAttribute("href"),
    ).toMatch(/^https:\/\/github\.com\//);
    await user.type(within(section).getByLabelText("Bot account token"), "nope-not-a-token-at-all");
    await user.click(within(section).getByRole("button", { name: "Connect" }));
    expect(
      await within(section).findByText(/doesn't look like a GitHub token/),
    ).toBeInTheDocument();
    const field = within(section).getByLabelText("Bot account token");
    await user.clear(field);
    await user.type(field, "github_pat_11ABCDEFG0123456789_x");
    await user.click(within(section).getByRole("button", { name: "Connect" }));
    // Connected: the repositories show up.
    expect(await repoGroup(BOT)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Connect a bot account" })).toBeNull();
  });

  it("says when the token expires soon, ran out or misses a permission", async () => {
    const user = userEvent.setup();
    renderApp("/github", polvera);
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
    renderApp("/github", polvera);
    await screen.findByText("polvo-bot");
    expect(screen.queryByText(LOOP_WAITS)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Demo states" }));
    await user.click(screen.getByRole("button", { name: "Review loop waits for Actions: Read" }));
    const line = await screen.findByText(LOOP_WAITS);
    const row = line.closest(".gh-conn") as HTMLElement;
    expect(within(row).getByText("Connected")).toBeInTheDocument();
    expect(faces(row)).toHaveLength(0);
    expect(await repoGroup(BOT)).toBeInTheDocument();
  });

  it("disconnects after asking, with no face on the question", async () => {
    const user = userEvent.setup();
    renderApp("/github", polvera);
    await user.click(await screen.findByRole("button", { name: "Disconnect…" }));
    const dialog = await screen.findByRole("dialog");
    expect(faces(dialog)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    expect(
      await screen.findByRole("region", { name: "Connect a bot account" }),
    ).toBeInTheDocument();
  });

  it("shows a paused repository, and resumes it: there is no Pause to start one", async () => {
    const user = userEvent.setup();
    const server = startMockServer();
    setActiveSpaceId(SPACE.polvera);
    expect((await post(server, `/repos/${BOT}/pause`, { paused: true })).ok).toBe(true);
    mountApp("/github");
    const bot = await repoGroup(BOT);
    expect(within(bot).getByText("Paused")).toBeInTheDocument();
    await user.click(within(bot).getByRole("button", { name: `Resume ${BOT}` }));
    await waitFor(() => expect(within(bot).queryByText("Paused")).toBeNull());
    expect(within(bot).queryByRole("button")).toBeNull();
  });

  it("asks to switch the plugin on where it is off", async () => {
    renderApp("/github", { spaceId: SPACE.cobu });
    expect(await screen.findByText("The GitHub plugin is switched off")).toBeInTheDocument();
  });
});
