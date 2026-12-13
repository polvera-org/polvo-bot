// The generic evals address, and the pull request alias onto the same service (#608). A source
// subject is addressed by `:rubric/:source/:subjectRef` (percent-encoded); `/api/quality/prs/...`
// stays as a thin alias that builds the `pr-quality`/`github` target from owner/repo/number.
import { addMember, getSpace, listMembers } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GitHubWork, type GitHubWorkService } from "../../src/plugins/registry.js";
import { spaceRefOf } from "../../src/spaces.js";
import { dbReachable } from "../e2e/support/stack.js";
import { startManage, type Manage } from "./support/manage.js";

const repo = "acme/app";
const baseSha = "a".repeat(40);
const mergeSha = "b".repeat(40);
const head = "c".repeat(40);
const genericUrl = (number: number | string) => `/api/evals/pr-quality/github/acme%2Fapp%23${number}`;
const aliasUrl = (number: number | string) => `/api/quality/prs/Acme/App/${number}`;
const ready = (spaceId: string, number: number) => ({ spaceId, source: "github", ref: `${repo}#${number}`, kind: "code_change" });
const delta = { lang: "ts" as const, eslint: null, importGraph: null, largeFiles: [], largeFilesGrown: 0 };
type Pull = Awaited<ReturnType<GitHubWorkService["pullDetail"]>>;
function pull(number: number, merged = true): Pull {
  return {
    number, merged, state: "closed", merge_commit_sha: mergeSha,
    merged_at: merged ? "2026-12-01T12:00:00Z" : null, updated_at: "2026-12-01T12:00:00Z",
    title: "feat: make work visible", body: "", draft: false, labels: [], user: null, html_url: "",
    base: { ref: "main", sha: head, repo: { full_name: repo } }, head: { ref: "topic", sha: head },
    changed_files: 1, commits: 1,
  };
}

describe.skipIf(!(await dbReachable()))("Evals API", () => {
  let m: Manage;
  let space: SpaceRef;
  let github: GitHubWorkService;
  const readPull = vi.fn<GitHubWorkService["pullDetail"]>(
    (_space, _repo, number) => Promise.resolve(pull(number, number !== 2)),
  );
  beforeAll(async () => {
    m = await startManage({ mode: "fake", logDestination: { write() {} } });
    space = spaceRefOf((await getSpace(m.spaceId))!);
    github = m.composed.deps.kernel.services.maybe(GitHubWork)!;
    vi.spyOn(github, "pullDetail").mockImplementation(readPull);
    vi.spyOn(github, "mergeParents").mockResolvedValue([baseSha]);
    vi.spyOn(github, "mergeFiles").mockResolvedValue([]);
    vi.spyOn(github, "linkedIssues").mockResolvedValue([]);
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("reads a scored subject at the generic address and the pull request alias", async () => {
    const events = m.composed.deps.kernel.events;
    events.emit("evals.subject.ready", ready(space.id, 1));
    await vi.waitFor(async () => {
      const generic = await m.c.get(genericUrl(1));
      expect(generic.status, generic.text).toBe(200);
      expect(generic.json).toMatchObject({
        result: {
          source: "github", subjectRef: "acme/app#1", subjectVersion: mergeSha, baseVersion: baseSha,
          state: "skipped", staticDelta: { eslint: null, importGraph: null },
        },
        defectLinks: [],
      });
    });
    const generic = await m.c.get(genericUrl(1));
    const alias = await m.c.get(aliasUrl(1));
    expect(alias.status, alias.text).toBe(200);
    expect(alias.json).toEqual(generic.json);
  });

  it("bounds the generic route's parameters", async () => {
    expect((await m.c.get("/api/evals/nope/github/acme%2Fapp%231")).status).toBe(404);
    expect((await m.c.get("/api/evals/pr-quality/nope/acme%2Fapp%231")).status).toBe(404);
    expect((await m.c.get("/api/evals/pr-quality/github/not-a-ref")).status).toBe(400);
    expect((await m.c.get("/api/evals/PR/github/x")).status).toBe(400);
  });

  it("authorizes writes as the space owner on both addresses", async () => {
    const user = (await listMembers(space.id)).find((member) => member.role === "owner")!;
    await addMember({ spaceId: space.id, userId: user.userId, role: "member" });
    try {
      expect((await m.c.get(genericUrl(1))).status).toBe(200);
      expect((await m.c.call("POST", `${genericUrl(1)}/score`, {})).status).toBe(403);
      expect((await m.c.call("POST", `${genericUrl(1)}/static`, { subjectVersion: mergeSha, baseVersion: baseSha, staticDelta: delta })).status).toBe(403);
      expect((await m.c.call("POST", `${aliasUrl(1)}/score`, {})).status).toBe(403);
      expect((await m.c.call("POST", `${aliasUrl(1)}/static`, { baseSha, mergeSha, staticDelta: delta })).status).toBe(403);
    } finally {
      await addMember({ spaceId: space.id, userId: user.userId, role: "owner" });
    }
  });

  it("answers not_ready for a subject the source does not confirm, on both addresses", async () => {
    const generic = await m.c.call("POST", `${genericUrl(2)}/score`, {});
    expect(generic.status, generic.text).toBe(200);
    expect(generic.json).toEqual({ state: "skipped", skipReason: "not_ready" });
    const alias = await m.c.call("POST", `${aliasUrl(2)}/score`, {});
    expect(alias.status, alias.text).toBe(200);
    expect(alias.json).toEqual({ state: "skipped", skipReason: "not_ready" });
  });

  it("stores one row for the alias and the generic static upload", async () => {
    const viaAlias = await m.c.call<{ id: string }>("POST", `${aliasUrl(3)}/static`, { baseSha, mergeSha, staticDelta: delta });
    expect(viaAlias.status, viaAlias.text).toBe(200);
    const viaGeneric = await m.c.call<{ id: string }>("POST", `${genericUrl(3)}/static`, { subjectVersion: mergeSha, baseVersion: baseSha, staticDelta: delta });
    expect(viaGeneric.status, viaGeneric.text).toBe(200);
    expect(viaGeneric.json).toMatchObject({ id: viaAlias.json.id, subjectVersion: mergeSha, baseVersion: baseSha, staticDelta: delta });
    expect((await m.c.get(genericUrl(3))).json).toMatchObject({ result: { id: viaAlias.json.id, staticDelta: delta } });
  });
});
