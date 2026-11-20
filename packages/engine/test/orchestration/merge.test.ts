// `merge_child`, `sync_child` and `run_checks` (design 12.2, 11.4, 12.4): a merge within the limits
// happens in the lead's folder; past them, or on a sensitive path, it goes to the owner; conflicts
// go back to the child or, for a few files, into the lead's folder; a restart in the middle of
// taking conflicts is caught; a child the owner wrote to during its merge stays open.
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ensureCurrentSegment,
  getLiveReviewItem,
  getSession,
  getThread,
  updateSession,
  updateWorkspace,
} from "@polvo/db";
import type { KernelEvents } from "@polvo/kernel";

import { EngineError } from "../../src/index.js";
import type { MergeChildOutput } from "../../src/index.js";
import { MERGED_INTO_LEAD_REFUSAL } from "../../src/orchestration/refusals.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { owner, until } from "../support/engine.js";
import {
  childRow,
  family,
  gitIn,
  lastResult,
  leadRun,
  lines,
  ofType,
  outputOf,
  put,
  refusalOf,
  reply,
  startCrew,
  toolStep,
} from "./support.js";
import type { Crew, Family } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const merge = (f: Family, more: Record<string, unknown> = {}) =>
  toolStep("merge_child", { child: f.child.id, ...more });
const sync = (f: Family) => toolStep("sync_child", { child: f.child.id });

describe.skipIf(!reachable)("merge_child and sync_child", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const merged = (f: Family) =>
    outputOf<MergeChildOutput>(lastResult(t, "merge_child", f.child.id));
  const refused = (f: Family, tool = "merge_child") => refusalOf(lastResult(t, tool, f.child.id));
  const branchExists = (f: Family, branch: string) => {
    try {
      gitIn(f.mirror, "rev-parse", "--verify", "-q", `refs/heads/${branch}`);
      return true;
    } catch {
      return false;
    }
  };
  const read = (dir: string, rel: string) => readFileSync(path.join(dir, rel), "utf8");

  it("merges a change within the limits into the lead's folder and closes the child", async () => {
    const f = await family(t);
    put(f.childDir, "feature.txt", "hello\n");
    const runId = await leadRun(t, f.lead, [merge(f)]);
    const out = merged(f);
    expect(out).toMatchObject({ state: "merged", files: 1, lines: 1, checks: "not_run" });
    expect(out.sha).toMatch(/^[0-9a-f]{40}$/);
    // The lead's folder and branch have it, as a merge commit with the child as second parent.
    expect(read(f.leadDir, "feature.txt")).toBe("hello\n");
    expect(gitIn(f.mirror, "rev-parse", `refs/heads/${f.leadBranch}`)).toBe(out.sha);
    expect(gitIn(f.mirror, "rev-list", "--parents", "-n", "1", out.sha!).split(" ")).toHaveLength(
      3,
    );
    // The child is closed: copy and branch gone, chat archived.
    const row = (await childRow(t, f.child.id))!;
    expect(row).toMatchObject({ state: "merged", mergedSha: out.sha });
    expect(row.closedAt).not.toBeNull();
    expect(existsSync(f.childDir)).toBe(false);
    expect(branchExists(f, f.childBranch)).toBe(false);
    const thread = await t.db((d) => getThread(d, f.child.childThreadId));
    expect(thread!.archivedAt).not.toBeNull();
    expect(ofType(await t.events(runId), "child.merged")).toEqual([
      expect.objectContaining({ childId: f.child.id, sha: out.sha, files: 1, additions: 1 }),
    ]);
  });

  it("a merged child's chat has nothing left to send: its pull request goes out with the lead's", async () => {
    const f = await family(t);
    put(f.childDir, "kept.txt", "kept\n");
    const childSession = await t.db((d) => ensureCurrentSegment(d, f.child.childThreadId));
    await t.engine.sessions.commit(t.space, childSession.id, {
      message: "kept",
      by: { userId: t.ownerId },
    });
    expect((await t.db((d) => getSession(d, childSession.id)))!.changes).toBe("committed");
    await leadRun(t, f.lead, [merge(f)]);
    expect(merged(f).state).toBe("merged");
    // Its copy and branch are gone, and so is anything it could keep or send.
    expect(await t.db((d) => getSession(d, childSession.id))).toMatchObject({
      checkoutPath: null,
      changes: "none",
    });
    const lead = (await t.db((d) => getThread(d, f.leadThreadId)))!;
    const leadTitle = lead.title.trim() || f.lead.name;
    const refusal = {
      code: "refused",
      message: `Merged into ${leadTitle}. It goes out with that chat's pull request.`,
      detail: { reason: MERGED_INTO_LEAD_REFUSAL, leadThreadId: f.leadThreadId },
    };
    const ask = () =>
      t.engine.sessions.requestPr(t.space, childSession.id, { by: { userId: t.ownerId } });
    await expect(ask()).rejects.toBeInstanceOf(EngineError);
    await expect(ask()).rejects.toMatchObject(refusal);
    // A chat merged before the fix still reads "committed": the refusal is the same, not
    // "This chat has no workspace folder."
    await t.db((d) => updateSession(d, childSession.id, { changes: "committed" }));
    await expect(ask()).rejects.toMatchObject(refusal);
  });

  it("merges 1000 lines locally and sends 1001 to the owner (lines)", async () => {
    const seen: KernelEvents["review.requested"][] = [];
    const off = t.kernel.events.on("review.requested", (e) => void seen.push(e));
    try {
      const small = await family(t);
      put(small.childDir, "a.txt", lines(1000));
      await leadRun(t, small.lead, [merge(small)]);
      expect(merged(small)).toMatchObject({ state: "merged", lines: 1000 });

      const big = await family(t);
      put(big.childDir, "b.txt", lines(1001));
      const runId = await leadRun(t, big.lead, [merge(big)]);
      expect(merged(big)).toMatchObject({ state: "in_review", reasons: ["lines"], lines: 1001 });
      expect(existsSync(path.join(big.leadDir, "b.txt"))).toBe(false);
      const item = await t.db((d) => getLiveReviewItem(d, big.child.id));
      expect(item).toMatchObject({
        kind: "child_merge",
        state: "open",
        reasons: ["lines"],
        files: 1,
        lines: 1001,
        childSha: gitIn(big.mirror, "rev-parse", `refs/heads/${big.childBranch}`),
      });
      expect(ofType(await t.events(runId), "review.requested")).toEqual([
        expect.objectContaining({ reviewItemId: item!.id, reasons: ["lines"], lines: 1001 }),
      ]);
      expect(seen).toEqual([
        expect.objectContaining({ reviewItemId: item!.id, leadThreadId: big.leadThreadId }),
      ]);
      // A second call while it is in review is refused; `route: "local"` changes nothing.
      await leadRun(t, big.lead, [merge(big, { route: "local" })]);
      expect(refused(big).reason).toBe("in_review");
    } finally {
      void off.dispose();
    }
  });

  // One family per test: four in one test outgrew the timeout under a whole-repo run.
  it("sends 26 files to the owner (files)", async () => {
    const many = await family(t);
    for (let i = 0; i < 26; i++) put(many.childDir, `many/f${i}.txt`, `${i}\n`);
    await leadRun(t, many.lead, [merge(many)]);
    expect(merged(many)).toMatchObject({ state: "in_review", reasons: ["files"], files: 26 });
  });

  it("sends a sensitive path to the owner (sensitive_file)", async () => {
    const attrs = await family(t);
    put(attrs.childDir, "sub/.gitattributes", "*.bin filter=evil\n");
    await leadRun(t, attrs.lead, [merge(attrs)]);
    expect(merged(attrs)).toMatchObject({ state: "in_review", reasons: ["sensitive_file"] });
  });

  it("sends a CI file to the owner (ci, publish_guard)", async () => {
    const ci = await family(t);
    put(ci.childDir, ".github/workflows/ci.yml", "on: push\n");
    await leadRun(t, ci.lead, [merge(ci)]);
    expect(merged(ci).reasons).toEqual(["ci", "publish_guard"]);
  });

  it("sends a small change to the owner when the lead asks (lead_choice)", async () => {
    const asked = await family(t);
    put(asked.childDir, "small.txt", "x\n");
    await leadRun(t, asked.lead, [merge(asked, { route: "review" })]);
    expect(merged(asked)).toMatchObject({ state: "in_review", reasons: ["lead_choice"] });
  });

  it("a renamed large file that is half rewritten cannot slip under the line limit", async () => {
    const f = await family(t, {
      leadSteps: [{ writeFile: { path: "big.txt", content: lines(800) } }],
    });
    expect(read(f.childDir, "big.txt")).toBe(lines(800));
    // Moved and half rewritten: with rename detection this is ~800 changed lines.
    rmSync(path.join(f.childDir, "big.txt"));
    put(f.childDir, "moved/big.txt", lines(400) + lines(400, "new"));
    await leadRun(t, f.lead, [merge(f)]);
    const out = merged(f);
    expect(out.state).toBe("in_review");
    expect(out.reasons).toEqual(["lines"]);
    expect(out.lines).toBe(1600);
    expect(out.files).toBe(2);
  });

  it("judges each of many small merges on its own diff against the lead's branch", async () => {
    const a = await family(t, { title: "small a" });
    const b = await family(t, { title: "small b", lead: a.lead, kid: a.kid });
    put(a.childDir, "a.txt", lines(600, "a"));
    put(b.childDir, "b.txt", lines(600, "b"));
    await leadRun(t, a.lead, [merge(a)]);
    await leadRun(t, a.lead, [merge(b)]);
    expect(merged(a)).toMatchObject({ state: "merged", lines: 600 });
    expect(merged(b)).toMatchObject({ state: "merged", lines: 600 });
    expect(read(a.leadDir, "a.txt")).toBe(lines(600, "a"));
    expect(read(a.leadDir, "b.txt")).toBe(lines(600, "b"));
  });

  it("conflicts go back to the child: sync writes markers, the child fixes them, the merge closes it", async () => {
    const f = await family(t);
    put(f.leadDir, "README.md", "# the lead's version\n");
    put(f.childDir, "README.md", "# the child's version\n");
    await leadRun(t, f.lead, [merge(f)]);
    expect(merged(f)).toMatchObject({ state: "conflicts", conflicts: ["README.md"] });
    expect(read(f.leadDir, "README.md")).toBe("# the lead's version\n");

    await leadRun(t, f.lead, [sync(f)]);
    const synced = outputOf<{ state: string; conflicts: string[] }>(
      lastResult(t, "sync_child", f.child.id),
    );
    expect(synced).toMatchObject({ state: "conflicts", conflicts: ["README.md"] });
    expect(read(f.childDir, "README.md")).toContain("<<<<<<<");

    await leadRun(t, f.lead, [sync(f)]);
    expect(refused(f, "sync_child").reason).toBe("sync_pending");
    await leadRun(t, f.lead, [merge(f)]);
    expect(refused(f).reason).toBe("markers_left");
    expect(refused(f).message).toContain("README.md");

    put(f.childDir, "README.md", "# both versions\n");
    await leadRun(t, f.lead, [merge(f)]);
    expect(merged(f).state).toBe("merged");
    expect(read(f.leadDir, "README.md")).toBe("# both versions\n");
  });

  it("sync_child without conflicts brings the lead's work into the child", async () => {
    const f = await family(t);
    put(f.leadDir, "from-lead.txt", "lead work\n");
    await leadRun(t, f.lead, [sync(f)]);
    const out = outputOf<{ state: string; conflicts: string[]; behind: number }>(
      lastResult(t, "sync_child", f.child.id),
    );
    expect(out).toEqual({ state: "reported", conflicts: [], behind: 0 });
    expect(read(f.childDir, "from-lead.txt")).toBe("lead work\n");
    const session = await t.db((d) => ensureCurrentSegment(d, f.child.childThreadId));
    expect(session.tipSha).toBe(gitIn(f.mirror, "rev-parse", `refs/heads/${f.childBranch}`));
  });

  it("conflicts here: the lead fixes the markers in its folder, then the merge closes the child", async () => {
    const f = await family(t);
    put(f.leadDir, "README.md", "# lead\n");
    put(f.childDir, "README.md", "# child\n");
    await leadRun(t, f.lead, [merge(f, { conflicts: "here" })]);
    expect(merged(f)).toMatchObject({ state: "conflicts", here: true, conflicts: ["README.md"] });
    expect(read(f.leadDir, "README.md")).toContain("<<<<<<<");

    await leadRun(t, f.lead, [merge(f)]);
    expect(refused(f).reason).toBe("markers_left");

    put(f.leadDir, "README.md", "# fixed by the lead\n");
    await leadRun(t, f.lead, [merge(f)]);
    const out = merged(f);
    expect(out.state).toBe("merged");
    expect(read(f.leadDir, "README.md")).toBe("# fixed by the lead\n");
    const row = (await childRow(t, f.child.id))!;
    expect(row.closedAt).not.toBeNull();
    expect(existsSync(f.childDir)).toBe(false);
  });

  it("conflicts here are refused over the space's limit and for a merge that needs review", async () => {
    const f = await family(t);
    for (let i = 0; i < 6; i++) {
      put(f.leadDir, `c${i}.txt`, `lead ${i}\n`);
      put(f.childDir, `c${i}.txt`, `child ${i}\n`);
    }
    await leadRun(t, f.lead, [merge(f, { conflicts: "here" })]);
    expect(refused(f).reason).toBe("too_many_conflicts");

    const g = await family(t);
    put(g.leadDir, "README.md", "# lead\n");
    put(g.childDir, "README.md", "# child\n");
    await leadRun(t, g.lead, [merge(g, { conflicts: "here", route: "review" })]);
    expect(refused(g).reason).toBe("needs_review");
    expect(read(g.leadDir, "README.md")).toBe("# lead\n");
  });

  it("sync_child is refused while the lead holds conflicts it took here (review M3)", async () => {
    const f = await family(t, { title: "here a" });
    const g = await family(t, { title: "here b", lead: f.lead, kid: f.kid });
    put(f.leadDir, "README.md", "# lead\n");
    put(f.childDir, "README.md", "# child\n");
    await leadRun(t, f.lead, [merge(f, { conflicts: "here" })]);
    expect(merged(f)).toMatchObject({ state: "conflicts", here: true });
    const leadTip = gitIn(f.mirror, "rev-parse", `refs/heads/${f.leadBranch}`);

    await leadRun(t, f.lead, [sync(g)]);
    const r = refused(g, "sync_child");
    expect(r.reason).toBe("merge_in_progress");
    expect(r.message).toContain("here a");
    // Nothing was committed on the lead's branch, and the second child got no markers.
    expect(gitIn(f.mirror, "rev-parse", `refs/heads/${f.leadBranch}`)).toBe(leadTip);
    expect(read(g.childDir, "README.md")).not.toContain("<<<<<<<");
  });

  it("a restart while conflicts were taken is caught (merge_interrupted), for the lead and the child", async () => {
    const f = await family(t);
    const pending = (branch: string) =>
      path.join(f.mirror, "polvo", "merge", branch.slice("agent/".length));
    const write = (branch: string) => {
      put(
        path.dirname(pending(branch)),
        path.basename(pending(branch)),
        JSON.stringify({
          from: f.childBranch,
          fromTip: f.child.baseSha,
          paths: ["README.md"],
          written: false,
        }),
      );
    };
    write(f.leadBranch);
    await leadRun(t, f.lead, [merge(f)]);
    expect(refused(f).reason).toBe("merge_interrupted");
    expect(existsSync(pending(f.leadBranch))).toBe(false);

    write(f.childBranch);
    await leadRun(t, f.lead, [sync(f)]);
    expect(refused(f, "sync_child").reason).toBe("merge_interrupted");
    expect(existsSync(pending(f.childBranch))).toBe(false);
  });

  it("leaves the child open with its copy when the owner wrote to it during the merge (M4)", async () => {
    const f = await family(t);
    put(f.childDir, "owner-race.txt", "x\n");
    const childSession = await t.db((d) => ensureCurrentSegment(d, f.child.childThreadId));
    const runs = t.engine.runs;
    const real = runs.isActive.bind(runs);
    // A run of the child started (or waits for a slot) between its commit and the clean-up.
    let armed = false;
    const commitRef = t.engine.internals.actions.commitRef;
    t.engine.internals.actions.commitRef = async (...args) => {
      const r = await commitRef(...args);
      if (args[2].id === childSession.id) armed = true;
      return r;
    };
    runs.isActive = (id) => (armed && id === childSession.id) || real(id);
    try {
      await leadRun(t, f.lead, [merge(f)]);
    } finally {
      runs.isActive = real;
      t.engine.internals.actions.commitRef = commitRef;
    }
    const out = merged(f);
    expect(out.state).toBe("reported");
    expect(out.message).toContain("owner wrote to the child during the merge");
    const row = (await childRow(t, f.child.id))!;
    expect(row.closedAt).toBeNull();
    expect(row.mergedSha).toBe(out.sha);
    expect(existsSync(path.join(f.childDir, "owner-race.txt"))).toBe(true);
    expect(read(f.leadDir, "owner-race.txt")).toBe("x\n");
    const thread = await t.db((d) => getThread(d, f.child.childThreadId));
    expect(thread!.archivedAt).toBeNull();
    expect(row.report).toContain("the owner wrote to it during the merge");
  });

  it("refuses a merge after the lead's chat moved to another folder (lead_moved)", async () => {
    const f = await family(t);
    const other = await t.workspace();
    const moved = await t.engine.threads.changeWorkspace(t.space, f.leadThreadId, other.id, {
      decision: "commit",
      by: { userId: t.ownerId },
    });
    expect(moved.ok).toBe(true);
    await leadRun(t, f.lead, [merge(f), sync(f)]);
    expect(refused(f).reason).toBe("lead_moved");
    expect(refused(f, "sync_child").reason).toBe("lead_moved");
  });

  it("is not offered to a child chat: a child cannot merge itself", async () => {
    const f = await family(t);
    put(f.childDir, "self.txt", "x\n");
    t.script(f.kid, [toolStep("merge_child", { child: f.child.id }), ...reply()]);
    await t.engine.threads.send(t.space, f.child.childThreadId, {
      text: "try",
      origin: owner(t.ownerId),
    });
    await t.settle();
    const tried = t.results("merge_child", (i) => i.child === f.child.id).at(-1)!;
    expect(tried.ok).toBe(false);
    expect((await childRow(t, f.child.id))!.closedAt).toBeNull();
    expect(existsSync(path.join(f.leadDir, "self.txt"))).toBe(false);
  });
});

describe.skipIf(!reachable)("run_checks", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("runs the folder's command for the lead and for a child; a child gets no proxy variables", async () => {
    const dump = path.join(t.dataDir, "check-env.txt");
    await t.db((d) =>
      updateWorkspace(d, t.ws.id, { checkCommand: `env > '${dump}'; test -f ok.txt` }),
    );
    const f = await family(t);
    const runs = t.engine.runs;
    const realEnv = runs.envOf.bind(runs);
    runs.envOf = (id) => {
      const e = realEnv(id);
      return e
        ? {
            ...e,
            HTTPS_PROXY: "http://token@127.0.0.1:9",
            http_proxy: "http://token@127.0.0.1:9",
            NO_PROXY: "x",
          }
        : e;
    };
    type Out = { result: string; sha: string | null; dirty: boolean; detail: string };
    const checked = (match: (i: Record<string, unknown>) => boolean) =>
      t.results("run_checks", match).at(-1)!.payload as Out;
    try {
      // The lead's own checks keep its environment as it is.
      await leadRun(t, f.lead, [{ callTool: { name: "run_checks", input: {} } }]);
      expect(checked((i) => i.child === undefined).result).toBe("failed");
      expect(readFileSync(dump, "utf8")).toContain("HTTPS_PROXY=http://token@127.0.0.1:9");

      await leadRun(t, f.lead, [toolStep("run_checks", { child: f.child.id })]);
      const failed = checked((i) => i.child === f.child.id);
      expect(failed.result).toBe("failed");
      const env = readFileSync(dump, "utf8");
      expect(env).not.toMatch(
        /^(HTTPS_PROXY|HTTP_PROXY|https_proxy|http_proxy|NO_PROXY|no_proxy)=/m,
      );
      let row = (await childRow(t, f.child.id))!;
      expect(row).toMatchObject({ checks: "failed", checksSha: failed.sha });

      put(f.childDir, "ok.txt", "ok\n");
      await leadRun(t, f.lead, [toolStep("run_checks", { child: f.child.id })]);
      const passed = checked((i) => i.child === f.child.id);
      expect(passed).toMatchObject({ result: "passed", dirty: false });
      row = (await childRow(t, f.child.id))!;
      expect(row).toMatchObject({ checks: "passed", checksSha: passed.sha });
      expect(passed.sha).toBe(gitIn(f.mirror, "rev-parse", `refs/heads/${f.childBranch}`));

      // No command: not_run, and the stored result stays.
      await t.db((d) => updateWorkspace(d, t.ws.id, { checkCommand: null }));
      await leadRun(t, f.lead, [toolStep("run_checks", { child: f.child.id })]);
      expect(checked((i) => i.child === f.child.id).result).toBe("not_run");
      expect((await childRow(t, f.child.id))!.checks).toBe("passed");
      // A merge reports the checks of the commit it merges.
      await leadRun(t, f.lead, [merge(f)]);
      expect(outputOf<MergeChildOutput>(lastResult(t, "merge_child", f.child.id))).toMatchObject({
        state: "merged",
        checks: "passed",
      });
    } finally {
      runs.envOf = realEnv;
      await t.db((d) => updateWorkspace(d, t.ws.id, { checkCommand: null }));
    }
  });

  it("keeps no result when the owner woke the child while its check ran (review m6)", async () => {
    const started = path.join(t.dataDir, "m6-started");
    const go = path.join(t.dataDir, "m6-go");
    // The command waits for the test, so the owner's message lands while it runs.
    await t.db((d) =>
      updateWorkspace(d, t.ws.id, {
        checkCommand: `: > '${started}'; while [ ! -f '${go}' ]; do sleep 0.05; done`,
      }),
    );
    try {
      const f = await family(t);
      t.script(f.lead, [toolStep("run_checks", { child: f.child.id }), ...reply()]);
      const sent = await t.ask(f.lead);
      await until(() => existsSync(started), "the check to start");
      t.script(f.kid, reply("woken by the owner"));
      const woke = await t.engine.threads.send(t.space, f.child.childThreadId, {
        text: "one more thing",
        origin: owner(t.ownerId),
      });
      if (woke.kind !== "started") throw new Error("expected the child's run to start");
      await t.engine.runs.wait(t.space, woke.runId, { timeoutMs: 15_000 });
      put(path.dirname(go), path.basename(go), "");
      await t.done(sent.runId);
      await t.settle();
      const out = t.results("run_checks", (i) => i.child === f.child.id).at(-1)!.payload as {
        result: string;
        sha: string | null;
        detail: string;
      };
      expect(out).toMatchObject({ result: "not_run", sha: null });
      expect(out.detail).toContain("changed while its checks ran");
      expect((await childRow(t, f.child.id))!).toMatchObject({ checks: "not_run", checksSha: null });
    } finally {
      put(path.dirname(go), path.basename(go), "");
      await t.db((d) => updateWorkspace(d, t.ws.id, { checkCommand: null }));
    }
  });
});
