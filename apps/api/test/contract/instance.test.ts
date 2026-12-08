// `/api/instance/update` (design docs/plans/prerelease-channel.design.md, section 6): who may ask,
// what the page is told, and the request file the host helper reads. GitHub is a stubbed fetch,
// and the helper's folders are temp folders (`deps.updates`), so nothing leaves the test.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { getBootstrap } from "@polvo/db";
import { updateRows } from "@polvo/db/testing";
import { prereleaseListSchema, updateInfoSchema, updateStartResult } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CACHE_MS, DEFAULT_REPO, UNREACHABLE_MS } from "../../src/updates.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "../support/world.js";
import type { World } from "../support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const OLD = "0.5.0-pre.1200.g0a1b2c3d4e5f";
const NEW = "0.5.0-pre.1287.g3f2a9c1b7d04";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const release = (tag: string) => ({
  tag_name: tag,
  draft: false,
  prerelease: tag.startsWith("prerelease-"),
  published_at: "2026-12-07T10:15:00Z",
  html_url: `https://github.com/${DEFAULT_REPO}/releases/tag/${tag}`,
});

const status = (o: Record<string, unknown> = {}) => ({
  schema: 1,
  id: "0b8f0e6e-3c1a-4b5e-9a57-1b2c3d4e5f60",
  kind: "prerelease",
  state: "running",
  step: "pull",
  from: "0.4.0",
  to: NEW,
  branch: "v0.5.0",
  sha: "3f2a9c1b7d04",
  backup: null,
  verified: null,
  message: "Downloading.",
  log: [],
  exitCode: null,
  startedAt: "2026-12-07T10:15:00Z",
  updatedAt: "2026-12-07T10:16:10Z",
  finishedAt: null,
  ...o,
});

describe.skipIf(!reachable)("/api/instance/update", () => {
  let w: World;
  let cookie: string;
  let root: string;
  let statusDir: string;
  let requestDir: string;
  let clock = 0;
  let github: Record<string, unknown>;
  let githubCalls: string[];

  const fetch = ((input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    githubCalls.push(url);
    const body = github[url.replace(`https://api.github.com/repos/${DEFAULT_REPO}`, "")];
    if (body === undefined) return Promise.resolve(new Response("{}", { status: 404 }));
    if (body instanceof Error) return Promise.reject(body);
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  }) as typeof globalThis.fetch;

  /** GitHub answers this from now on (the cache is skipped by moving the clock past it). */
  const githubSays = (routes: Record<string, unknown>) => {
    github = routes;
    clock += CACHE_MS;
  };
  const withHelper = () =>
    writeFileSync(path.join(statusDir, "helper.env"), `schema=1\nchannel=1\nrepo=${DEFAULT_REPO}\n`);
  const call = (method: "GET" | "POST", url: string, body?: unknown, who: string | undefined = cookie) =>
    w.call(method, url, { ...(who ? { cookie: who } : {}), ...(body !== undefined ? { body } : {}) });
  const code = (res: { json: <T>() => T }) => res.json<{ error: { code: string; message: string } }>().error;

  beforeAll(async () => {
    w = await startWorld();
    cookie = (await w.setup()).cookie;
  });
  afterAll(async () => {
    await w?.close();
  });
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "polvo-update-"));
    statusDir = path.join(root, "run");
    requestDir = path.join(root, "data", "ops", "upgrade");
    mkdirSync(statusDir);
    githubCalls = [];
    githubSays({
      "/releases/latest": release("v0.5.0"),
      "/releases?per_page=100": [release(`prerelease-${NEW}`), release(`prerelease-${OLD}`), release("v0.4.0")],
    });
    w.deps.updates = { fetch, now: () => clock, statusDir, requestDir };
    w.deps.version = "0.4.0";
  });
  afterEach(() => {
    delete w.deps.updates;
    rmSync(root, { recursive: true, force: true });
  });

  describe("who may ask", () => {
    it("needs a session on every route", async () => {
      for (const [m, u] of [
        ["GET", "/api/instance/update"],
        ["GET", "/api/instance/update/prereleases"],
        ["POST", "/api/instance/update"],
      ] as const)
        expect((await call(m, u, m === "POST" ? { kind: "release", version: "0.5.0" } : undefined, "")).statusCode, u).toBe(401);
    });

    it("refuses a signed-in user who is not the install's owner, on every route", async () => {
      withHelper();
      const owner = (await getBootstrap())!.ownerUserId!;
      await updateRows(null, "bootstrap", { id: 1 }, { owner_user_id: null });
      try {
        for (const [m, u] of [
          ["GET", "/api/instance/update"],
          ["GET", "/api/instance/update/prereleases"],
          ["POST", "/api/instance/update"],
        ] as const) {
          const res = await call(m, u, m === "POST" ? { kind: "release", version: "0.5.0" } : undefined);
          expect(res.statusCode, u).toBe(403);
          expect(code(res)).toEqual({ code: "forbidden", message: "Only the owner of this install can update it." });
        }
        expect(existsSync(path.join(requestDir, "request"))).toBe(false);
      } finally {
        await updateRows(null, "bootstrap", { id: 1 }, { owner_user_id: owner });
      }
    });

    it("lets the owner in without picking a space", async () => {
      expect((await call("GET", "/api/instance/update")).statusCode).toBe(200);
    });
  });

  describe("GET /api/instance/update", () => {
    it("says what runs, that there is no helper, and the newest release", async () => {
      githubSays({ "/releases/latest": release("v0.5.0") });
      const info = updateInfoSchema.parse((await call("GET", "/api/instance/update")).json());
      expect(info).toMatchObject({
        running: { version: "0.4.0", build: null, channel: "release", branch: null },
        helper: "absent",
        release: { newest: { version: "0.5.0", url: `https://github.com/${DEFAULT_REPO}/releases/tag/v0.5.0` }, newer: true },
        job: null,
      });
      expect(Number.isNaN(Date.parse(info.checkedAt))).toBe(false);
    });

    it("says the helper is there when helper.env is", async () => {
      withHelper();
      expect(updateInfoSchema.parse((await call("GET", "/api/instance/update")).json()).helper).toBe("available");
    });

    it("reads a pre-release install's branch and commit from its version", async () => {
      githubSays({ "/releases/latest": release("v0.4.0") });
      w.deps.version = NEW;
      const info = updateInfoSchema.parse((await call("GET", "/api/instance/update")).json());
      expect(info.running).toEqual({ version: NEW, build: "3f2a9c1b7d04", channel: "prerelease", branch: "v0.5.0" });
      // 0.4.0 is not newer than a 0.5.0 build.
      expect(info.release?.newer).toBe(false);
    });

    it("says nothing newer when the newest release is the one running", async () => {
      githubSays({ "/releases/latest": release("v0.4.0") });
      expect(updateInfoSchema.parse((await call("GET", "/api/instance/update")).json()).release).toMatchObject({ newer: false });
    });

    it("answers release null when GitHub cannot be reached", async () => {
      githubSays({ "/releases/latest": new Error("offline") });
      const res = await call("GET", "/api/instance/update");
      expect(res.statusCode).toBe(200);
      expect(updateInfoSchema.parse(res.json()).release).toBeNull();
    });

    it("asks GitHub once in five minutes, and again on refresh", async () => {
      await call("GET", "/api/instance/update");
      await call("GET", "/api/instance/update");
      expect(githubCalls).toHaveLength(1);
      await call("GET", "/api/instance/update?refresh=1");
      expect(githubCalls).toHaveLength(2);
    });

    it("parses the helper's status.json as the job", async () => {
      writeFileSync(path.join(statusDir, "status.json"), JSON.stringify(status()));
      const info = updateInfoSchema.parse((await call("GET", "/api/instance/update")).json());
      expect(info.job).toEqual(status());
    });

    it("shows the helper's refusal of a request it could not read (no id, no kind)", async () => {
      // Word for word what deploy/workspace/polvo's status_write writes after parse_request fails.
      const refused = `{
  "schema": 1,
  "id": null,
  "kind": null,
  "state": "refused",
  "step": "done",
  "from": "0.4.0",
  "to": null,
  "branch": null,
  "sha": null,
  "backup": null,
  "verified": null,
  "message": "The update request was refused: it is not one this server accepts. Nothing was changed.",
  "log": [],
  "exitCode": 1,
  "startedAt": "2026-12-07T10:15:00Z",
  "updatedAt": "2026-12-07T10:15:01Z",
  "finishedAt": "2026-12-07T10:15:01Z"
}
`;
      writeFileSync(path.join(statusDir, "status.json"), refused);
      const info = updateInfoSchema.parse((await call("GET", "/api/instance/update")).json());
      expect(info.job).toEqual(JSON.parse(refused));
      expect(info.request).toBeNull();
    });

    it("shows any request file as a job waiting for the server, with its age, as POST sees it", async () => {
      withHelper();
      mkdirSync(requestDir, { recursive: true });
      writeFileSync(path.join(requestDir, "request"), "garbage\n");
      const info = updateInfoSchema.parse((await call("GET", "/api/instance/update")).json());
      expect(info.job).toMatchObject({ id: null, kind: null, state: "running", step: "resolve" });
      expect(Math.abs(Date.parse(info.request!.since) - Date.now())).toBeLessThan(60_000);
      expect((await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" })).statusCode).toBe(409);
    });

    it("answers job null for a malformed status.json", async () => {
      writeFileSync(path.join(statusDir, "status.json"), JSON.stringify(status({ state: "exploded" })));
      expect(updateInfoSchema.parse((await call("GET", "/api/instance/update")).json()).job).toBeNull();
      writeFileSync(path.join(statusDir, "status.json"), "{");
      expect(updateInfoSchema.parse((await call("GET", "/api/instance/update")).json()).job).toBeNull();
    });
  });

  describe("GET /api/instance/update/prereleases", () => {
    it("lists each branch's builds, newest first, with which are newer than what runs", async () => {
      w.deps.version = OLD;
      const list = prereleaseListSchema.parse((await call("GET", "/api/instance/update/prereleases")).json());
      expect(list.reachable).toBe(true);
      expect(list.branches).toEqual([
        {
          branch: "v0.5.0",
          builds: [
            {
              version: NEW,
              sha: "3f2a9c1b7d04",
              builtAt: "2026-12-07T10:15:00Z",
              commitUrl: `https://github.com/${DEFAULT_REPO}/commit/3f2a9c1b7d04`,
              newer: true,
            },
            expect.objectContaining({ version: OLD, newer: false }),
          ],
        },
      ]);
    });

    it("says unreachable when GitHub cannot be reached", async () => {
      githubSays({ "/releases?per_page=100": new Error("offline") });
      expect(prereleaseListSchema.parse((await call("GET", "/api/instance/update/prereleases")).json())).toEqual({
        branches: [],
        reachable: false,
      });
    });
  });

  describe("POST /api/instance/update", () => {
    it("needs the server's helper, and gives the command to run instead", async () => {
      const res = await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" });
      expect(res.statusCode).toBe(503);
      expect(code(res).code).toBe("not_configured");
      expect(code(res).message).toContain("On this machine run: sudo polvo upgrade 0.5.0");
      expect(existsSync(requestDir)).toBe(false);
      const pre = await call("POST", "/api/instance/update", { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04" });
      expect(pre.statusCode).toBe(503);
      expect(code(pre).message).toContain("On this machine run: sudo polvo upgrade --branch v0.5.0 --sha 3f2a9c1b7d04");
    });

    it("writes the release request exactly, and answers the job as running", async () => {
      withHelper();
      const res = await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" });
      expect(res.statusCode).toBe(202);
      const { job } = updateStartResult.parse(res.json());
      expect(job).toMatchObject({ kind: "release", state: "running", step: "resolve", from: "0.4.0", to: "0.5.0", exitCode: null });
      expect(job.id).toMatch(UUID_RE);
      expect(readFileSync(path.join(requestDir, "request"), "utf8")).toBe(`schema=1\nid=${job.id}\nkind=release\nversion=0.5.0\n`);
      expect(readdirSync(requestDir)).toEqual(["request"]);
    });

    it("writes a pre-release request with the branch and commit, and names the build", async () => {
      withHelper();
      const res = await call("POST", "/api/instance/update", { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04" });
      expect(res.statusCode).toBe(202);
      const { job } = updateStartResult.parse(res.json());
      expect(job).toMatchObject({ kind: "prerelease", to: NEW, branch: "v0.5.0", sha: "3f2a9c1b7d04" });
      expect(readFileSync(path.join(requestDir, "request"), "utf8")).toBe(
        `schema=1\nid=${job.id}\nkind=prerelease\nbranch=v0.5.0\nsha=3f2a9c1b7d04\n`,
      );
    });

    it("shows the request as the running job until the helper takes it", async () => {
      withHelper();
      writeFileSync(path.join(statusDir, "status.json"), JSON.stringify(status({ state: "succeeded", step: "done" })));
      const { job } = updateStartResult.parse((await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" })).json());
      const info = updateInfoSchema.parse((await call("GET", "/api/instance/update")).json());
      expect(info.job).toMatchObject({ id: job.id, state: "running", step: "resolve", kind: "release", to: "0.5.0" });
    });

    it("refuses a second update while one runs or waits", async () => {
      withHelper();
      expect((await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" })).statusCode).toBe(202);
      let res = await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" });
      expect(res.statusCode).toBe(409);
      expect(code(res)).toEqual({ code: "conflict", message: "An update is already running." });

      rmSync(path.join(requestDir, "request"));
      writeFileSync(path.join(statusDir, "status.json"), JSON.stringify(status()));
      res = await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" });
      expect(res.statusCode).toBe(409);
      expect(existsSync(path.join(requestDir, "request"))).toBe(false);
    });

    it("refuses a bad branch, commit or version", async () => {
      withHelper();
      for (const body of [
        { kind: "prerelease", branch: "dev", sha: "3f2a9c1b7d04" },
        { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1" },
        { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04", url: "https://evil.test" },
        { kind: "release", version: NEW },
        { kind: "release", version: "0.5.0\nkind=prerelease" },
        { kind: "release" },
      ]) {
        const res = await call("POST", "/api/instance/update", body);
        expect(res.statusCode, JSON.stringify(body)).toBe(400);
        expect(code(res).code).toBe("validation_error");
      }
      expect(existsSync(requestDir)).toBe(false);
    });

    it("only moves forward", async () => {
      withHelper();
      w.deps.version = NEW;
      let res = await call("POST", "/api/instance/update", { kind: "prerelease", branch: "v0.5.0", sha: "0a1b2c3d4e5f" });
      expect(res.statusCode).toBe(400);
      expect(code(res).message).toBe(
        `${OLD} is older than the installed ${NEW}. Database changes cannot be undone, so polvo only moves forward.`,
      );
      res = await call("POST", "/api/instance/update", { kind: "release", version: "0.4.0" });
      expect(res.statusCode).toBe(400);
      res = await call("POST", "/api/instance/update", { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04" });
      expect(res.statusCode).toBe(400);
      expect(code(res).message).toBe(`${NEW} is already installed.`);
      expect(existsSync(requestDir)).toBe(false);
    });

    it("updates to the newest release only", async () => {
      withHelper();
      for (const version of ["99.0.0", "0.4.1", "0.5.0-rc.1"]) {
        const res = await call("POST", "/api/instance/update", { kind: "release", version });
        expect(res.statusCode, version).toBe(400);
        expect(code(res).message).toBe("That is not the newest release. Check again, then pick the one shown.");
      }
      githubSays({ "/releases/latest": new Error("offline") });
      const res = await call("POST", "/api/instance/update", { kind: "release", version: "0.5.0" });
      expect(res.statusCode).toBe(502);
      expect(existsSync(requestDir)).toBe(false);
    });

    it("asks GitHub again soon after it could not be reached", async () => {
      withHelper();
      githubSays({ "/releases?per_page=100": new Error("offline") });
      const body = { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04" };
      expect((await call("POST", "/api/instance/update", body)).statusCode).toBe(502);
      github = { "/releases?per_page=100": [release(`prerelease-${NEW}`)] };
      clock += UNREACHABLE_MS;
      expect((await call("POST", "/api/instance/update", body)).statusCode).toBe(202);
    });

    it("refuses a commit that has no build", async () => {
      withHelper();
      const res = await call("POST", "/api/instance/update", { kind: "prerelease", branch: "v0.5.0", sha: "ffffffffffff" });
      expect(res.statusCode).toBe(400);
      expect(code(res).message).toBe("No build of that commit was found.");
      // A build of another branch is not that branch's.
      const other = await call("POST", "/api/instance/update", { kind: "prerelease", branch: "v0.6.0", sha: "3f2a9c1b7d04" });
      expect(code(other).message).toBe("No build of that commit was found.");
      expect(existsSync(requestDir)).toBe(false);
    });

    it("says so when GitHub cannot be reached to check a build", async () => {
      withHelper();
      githubSays({ "/releases?per_page=100": new Error("offline") });
      const res = await call("POST", "/api/instance/update", { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04" });
      expect(res.statusCode).toBe(502);
      expect(code(res).code).toBe("upstream_error");
      expect(existsSync(requestDir)).toBe(false);
    });
  });
});
