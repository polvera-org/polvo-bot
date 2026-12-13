import { createServer } from "node:http";
import { once } from "node:events";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { githubEnv } from "../src/env.js";
import { createWork } from "../src/work.js";
import { databaseAvailable, openTestDb, sha, world } from "./support.js";
import type { TestDb, World } from "./support.js";

const asUrl = (input: Parameters<typeof fetch>[0]) =>
  input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);

const candidate = { repo: "acme/app", number: 7, headRepo: "acme/fork", headRef: "polvo/build" };
const createdAt = "2026-11-06T01:00:00Z";
const mergedAt = "2026-11-07T01:00:00Z";
const firstAt = "2026-11-05T01:00:00Z";
const commit = (id: string, parent: string, date = firstAt) => ({
  sha: sha(id),
  parents: [{ sha: sha(parent) }],
  commit: { committer: { date } },
});
const commits = [commit("a", "e"), commit("b", "a", createdAt)];
const pull = {
  number: 7,
  created_at: createdAt,
  merged_at: mergedAt,
  merged: true,
  state: "closed",
  merge_commit_sha: sha("c"),
  commits: 2,
  base: { repo: { full_name: "Acme/App" } },
  head: { repo: { full_name: "acme/fork" }, ref: "polvo/build", sha: sha("b") },
};
const issue = {
  id: "I_1",
  projectItems: {
    pageInfo: { hasNextPage: false },
    nodes: [
      { project: { id: "P_other" }, fieldValueByName: { name: "S" } },
      { project: { id: "P_board" }, fieldValueByName: { name: "M" } },
    ],
  },
};
const projects = (nodes: unknown[] = [issue], hasNextPage = false) => ({
  data: {
    repository: {
      nameWithOwner: "Acme/App",
      pullRequest: {
        number: 7,
        closingIssuesReferences: { pageInfo: { hasNextPage }, nodes },
      },
    },
  },
});

describe.skipIf(!databaseAvailable())("scorecard GitHub evidence", () => {
  let db: TestDb;
  let w: World;
  let paths: string[];
  let pullReply: Response;
  let commitReply: Response;
  let projectReply: Response;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });
  beforeEach(async () => {
    w = await world(db);
    paths = [];
    pullReply = Response.json(pull);
    commitReply = Response.json(commits);
    projectReply = Response.json(projects());
    w.scope.deps.fetch = (url) => {
      const path = asUrl(url).pathname;
      paths.push(path);
      return Promise.resolve(
        path === "/graphql" ? projectReply : path.endsWith("/commits") ? commitReply : pullReply,
      );
    };
  });
  afterEach(async () => {
    await w?.close();
  });

  const read = (
    options: {
      maxReads?: number;
      signal?: AbortSignal;
      deadlineAt?: number;
      projectId?: string | null;
    } = {},
    candidates = [candidate],
  ) =>
    createWork(new Map([[w.space.id, w.scope]])).scorecardEvidence(w.space, candidates, {
      maxReads: 10,
      deadlineAt: Date.now() + 5_000,
      projectId: "P_board",
      ...options,
    });

  it("proves a canonical merge, the first PR commit, and exact Size on the configured project", async () => {
    expect(await read()).toEqual({
      reads: 3,
      results: [
        {
          status: "merged",
          subject: { source: "github", ref: "acme/app#7" },
          repo: "acme/app",
          number: 7,
          headRepo: "acme/fork",
          headRef: "polvo/build",
          headSha: sha("b"),
          mergeSha: sha("c"),
          createdAt,
          mergedAt,
          firstCommit: { status: "verified", value: { sha: sha("a"), at: firstAt } },
          size: { status: "verified", value: "M" },
        },
      ],
    });
    expect(paths).toEqual([
      "/repos/acme/app/pulls/7",
      "/repos/acme/app/pulls/7/commits",
      "/graphql",
    ]);
  });

  it.each([
    { number: 8 },
    { base: { repo: { full_name: "acme/wrong" } } },
    { head: { ...pull.head, ref: "other" } },
    { head: { ...pull.head, repo: { full_name: "acme/wrong" } } },
    { merge_commit_sha: "not-a-sha" },
    { merged_at: "tomorrow" },
  ])("leaves mismatched or malformed PR evidence unavailable (%j)", async (patch) => {
    pullReply = Response.json({ ...pull, ...patch });
    expect(await read()).toEqual({ reads: 1, results: [{ status: "unavailable" }] });
  });

  it("distinguishes verified unmerged, denied, invalid candidate, and exhausted reads", async () => {
    pullReply = Response.json({ ...pull, merged: false, merged_at: null, state: "closed" });
    expect(await read({ maxReads: 1 }, [candidate, { ...candidate, number: 8 }])).toEqual({
      reads: 1,
      results: [{ status: "not_merged" }, { status: "incomplete", reason: "budget" }],
    });
    pullReply = Response.json({ message: "denied" }, { status: 403 });
    expect(await read()).toEqual({ reads: 1, results: [{ status: "unavailable" }] });
    expect(await read({}, [{ ...candidate, repo: "acme/.." }])).toEqual({
      reads: 0,
      results: [{ status: "unavailable" }],
    });
  });

  it("spends the caller budget on merge verification before optional reads", async () => {
    expect(await read({ maxReads: 1 })).toMatchObject({
      reads: 1,
      results: [
        {
          status: "merged",
          firstCommit: { status: "incomplete", reason: "budget" },
          size: { status: "incomplete", reason: "budget" },
        },
      ],
    });
  });

  it.each([
    [commits.slice(0, 1), undefined, "incomplete"],
    [commits, '<https://example.invalid/next>; rel="next"', "incomplete"],
    [[commits[0], commit("f", "a")], undefined, "unknown"],
    [[commits[0], commit("b", "f")], undefined, "unknown"],
    [[commits[0], commit("b", "a", "bad-date")], undefined, "unknown"],
  ] as const)("declines unproven first commits", async (items, link, status) => {
    commitReply = Response.json(items, link ? { headers: { link } } : undefined);
    expect(await read()).toMatchObject({
      results: [{ status: "merged", firstCommit: { status } }],
    });
  });

  it.each([
    [projects([issue, { ...issue, id: "I_2" }]), "unknown"],
    [projects([issue], true), "incomplete"],
    [
      projects([
        { ...issue, projectItems: { ...issue.projectItems, pageInfo: { hasNextPage: true } } },
      ]),
      "incomplete",
    ],
    [
      projects([
        {
          ...issue,
          projectItems: {
            ...issue.projectItems,
            nodes: [{ project: { id: "P_board" }, fieldValueByName: { name: "m" } }],
          },
        },
      ]),
      "unknown",
    ],
    [{ errors: [{ message: "Project access denied" }] }, "unknown"],
  ] as const)("returns unverified project evidence without guessing", async (body, status) => {
    projectReply = Response.json(body);
    expect(await read()).toMatchObject({ results: [{ status: "merged", size: { status } }] });
  });

  it("checks every commit page, shares duplicate evidence, and stops at the read budget", async () => {
    const chain = Array.from({ length: 101 }, (_, i) => ({
      sha: (i + 1).toString(16).padStart(40, "0"),
      parents: [{ sha: i.toString(16).padStart(40, "0") }],
      commit: { committer: { date: firstAt } },
    }));
    w.scope.deps.fetch = (input) => {
      const url = asUrl(input);
      paths.push(url.pathname + url.search);
      if (!url.pathname.endsWith("/commits"))
        return Promise.resolve(
          Response.json({
            ...pull,
            commits: chain.length,
            head: { ...pull.head, sha: chain.at(-1)?.sha },
          }),
        );
      return Promise.resolve(
        url.searchParams.get("page") === "1"
          ? Response.json(chain.slice(0, 100), {
              headers: { link: '<https://example.invalid/ignored>; rel="next"' },
            })
          : Response.json(chain.slice(100)),
      );
    };
    const repeated = [candidate, { ...candidate, repo: "Acme/App" }];
    const partial = await read({ maxReads: 2, projectId: null }, repeated);
    expect(partial).toMatchObject({
      reads: 2,
      results: [
        { firstCommit: { status: "incomplete", reason: "budget" } },
        { firstCommit: { status: "incomplete", reason: "budget" } },
      ],
    });
    paths.length = 0;
    const full = await read({ maxReads: 3, projectId: null }, repeated);
    const firstCommit = { status: "verified", value: { sha: chain[0]?.sha, at: firstAt } };
    expect(full).toMatchObject({ reads: 3, results: [{ firstCommit }, { firstCommit }] });
    expect(paths).toEqual([
      "/repos/acme/app/pulls/7",
      "/repos/acme/app/pulls/7/commits?per_page=100&page=1",
      "/repos/acme/app/pulls/7/commits?per_page=100&page=2",
    ]);
  });

  it("omits the project request when no board is configured", async () => {
    expect(await read({ projectId: null })).toMatchObject({
      reads: 2,
      results: [{ size: { status: "unknown" } }],
    });
  });

  it.each(["deadline", "cancelled"] as const)(
    "aborts an in-flight loopback response on %s",
    async (reason) => {
      const controller = new AbortController();
      let closed: Promise<unknown> | undefined;
      const server = createServer((_req, res) => {
        closed = once(res, "close");
        res.writeHead(200, { "content-type": "application/json" });
        res.write("{");
        if (reason === "cancelled") controller.abort();
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No fixture port");
      w.scope.deps.env = () => githubEnv({}, { apiBase: `http://127.0.0.1:${addr.port}` });
      w.scope.deps.fetch = fetch;
      try {
        expect(await read({ signal: controller.signal, deadlineAt: Date.now() + 500 })).toEqual({
          reads: 1,
          results: [{ status: "incomplete", reason }],
        });
        expect(closed).toBeDefined();
        await closed;
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );
});
