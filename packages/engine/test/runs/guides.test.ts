// Extension guides (design 11.7, 13.1) are host text for trusted runs only: an untrusted run (a
// pinned checkout of a change nobody vetted) gets no guide, even from an extension that answers
// for every run, and is not even asked for one. The lead's guide is one of them, so a lead
// reviewing a pull request never learns about spawning there.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import type { Workspace } from "@polvo/db";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

const GUIDE = "GUIDE: you lead children.";

describe.skipIf(!reachable)("guides and untrusted runs", () => {
  let db: TestDb;
  let t: TestEngine;
  let safe: FakeHarness;
  let ws: Workspace;
  let prSha: string;
  const asked: string[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    safe = createFakeHarness({ id: "fake-safe", capabilities: { untrusted: true } });
    t = await startEngine({ space: await db.space(), harnesses: [safe] });
    t.engine.extend({
      name: "test-guide",
      guide: (scope) => {
        asked.push(scope.runId);
        return GUIDE;
      },
    });
    ws = await t.workspace();
    const src = ws.sourcePath!;
    git(src, "checkout", "-q", "-b", "pr");
    writeFileSync(path.join(src, "README.md"), "# changed\n");
    git(src, "add", "-A");
    git(src, "commit", "-q", "-m", "pr");
    prSha = git(src, "rev-parse", "HEAD");
    git(src, "update-ref", "refs/pull/1/head", prSha);
    git(src, "checkout", "-q", "main");
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("a standard run gets the guide at the end of its instructions", async () => {
    const agent = await t.agent({ harness: "fake-safe", canLead: true });
    safe.script(fakeScripts.reply("ok"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "hello",
      origin: owner(t.ownerId),
      harness: "fake-safe",
    });
    await t.done(started.runId);
    const req = safe.calls.find((c) => c.req.runId === started.runId)!.req;
    expect(req.instructions.endsWith(`\n\n${GUIDE}`)).toBe(true);
    expect(asked).toContain(started.runId);
  });

  it("an untrusted run gets no guide and is not asked for one", async () => {
    const agent = await t.agent({ harness: "fake-safe", canLead: true });
    safe.script(fakeScripts.reply("looks fine"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Review the change.",
      origin: owner(t.ownerId),
      harness: "fake-safe",
      profile: "untrusted",
      checkout: { workspaceId: ws.id, fetchRef: "refs/pull/1/head", sha: prSha, mode: "read" },
    });
    const outcome = await t.done(started.runId);
    expect(outcome.state).toBe("succeeded");
    const req = safe.calls.find((c) => c.req.runId === started.runId)!.req;
    expect(req.profile).toBe("untrusted");
    expect(req.instructions).not.toContain(GUIDE);
    expect(asked).not.toContain(started.runId);
  });
});
