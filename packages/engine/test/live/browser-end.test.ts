// The browser a run leaves open ends with the run (#373), with the real `agent-browser` shim and
// its Chrome, through whole engine runs: the run's agent opens a test page and never
// closes it. When the run ends, nothing of its browser is left (the daemon's session, which holds
// its Chrome) and its socket dir is gone; the next run, in the same slot, starts a fresh browser
// on a blank page.
// The agent runs `agent-browser` by name, from the run's PATH, which starts with this checkout's
// shim (deploy/agent/bin): it runs the image's real CLI and Chrome, so this checks the shim as
// changed here, not the one the box was built with. Skipped unless the image's browser is
// installed in /opt/polvo/agent and a test database is reachable. One Chrome at a time.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { RunRequest } from "@polvo/kernel";
import { browserSocketDir } from "@polvo/kernel/harness";
import {
  BROWSER_PAGE_TITLE,
  browserMissing,
  createFakeHarness,
  fakeScripts,
  type FakeHarness,
} from "@polvo/kernel/testing";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const MISSING = browserMissing();
const reachable = MISSING === null && (await postgresReachable());
if (MISSING === null && !reachable) console.warn(SKIP_MESSAGE);
const UID = process.getuid!();
/** This checkout's shim, first on the run's PATH. */
const SHIM_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../deploy/agent/bin",
);
const SHIM = path.join(SHIM_DIR, "agent-browser");

/** What the agent saw in each run: its slot, its daemon's pid and the url `get url` printed. */
interface Seen {
  runId: string;
  slot: string;
  daemon: number;
  firstUrl: string;
  /** The daemon's session while the run was on: the daemon and its Chrome, and their command lines. */
  session: number[];
  commands: string[];
}
const seen: Seen[] = [];

/** `agent-browser <args>` as the run's agent: by name, in the run's environment. */
function browser(req: RunRequest, args: string[]): string {
  const r = spawnSync("agent-browser", args, {
    env: { ...req.env },
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.status !== 0) throw new Error(`agent-browser ${args.join(" ")}: ${r.stderr || r.error}`);
  return r.stdout.trim();
}

/** The pids of session `sid`, from /proc: running, not zombies. */
function sessionPids(sid: number): number[] {
  const out: number[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (f[0] !== "Z" && Number(f[3]) === sid) out.push(Number(name));
    } catch {
      // gone meanwhile
    }
  }
  return out;
}

const cmdline = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
  } catch {
    return "";
  }
};

describe.skipIf(!reachable)(
  `a run's browser ends with the run${MISSING ? ` (skipped: ${MISSING})` : ""}`,
  () => {
    let db: TestDb;
    let t: TestEngine;
    let fake: FakeHarness;
    let pageDir: string;
    let pageUrl: string;

    beforeAll(async () => {
      // A page file, not a loopback server: the agent's calls block this process (spawnSync).
      pageDir = mkdtempSync(path.join(tmpdir(), "browser-end-page-"));
      writeFileSync(
        path.join(pageDir, "page.html"),
        `<!doctype html><title>${BROWSER_PAGE_TITLE}</title><p>left open</p>`,
      );
      pageUrl = `file://${pageDir}/page.html`;
      db = await openTestDb();
      // The agent: `get url` first (a fresh browser is on a blank page), then open the test page and
      // leave it open. One slot: both runs get slot 0.
      fake = createFakeHarness({
        defaultScript: (req) => {
          const firstUrl = browser(req, ["get", "url"]);
          browser(req, ["open", pageUrl]);
          expect(browser(req, ["get", "title"])).toBe(BROWSER_PAGE_TITLE);
          const dir = browserSocketDir(UID, req.runId);
          expect(req.env.PATH!.split(":")[0]).toBe(SHIM_DIR);
          const daemon = Number(readFileSync(`${dir}/default.pid`, "utf8"));
          const session = sessionPids(daemon);
          seen.push({
            runId: req.runId,
            slot: req.env.POLVO_RUN_SLOT!,
            daemon,
            firstUrl,
            session,
            commands: session.map(cmdline),
          });
          return fakeScripts.reply("left the page open");
        },
      });
      t = await startEngine({
        space: await db.space(),
        harnesses: [fake],
        config: { maxRuns: 1, harnessPath: `${SHIM_DIR}:/usr/bin:/bin` },
      });
    });
    afterAll(async () => {
      // A failed run may have left its browser: close it through the shim, then its dir.
      for (const s of seen) {
        const dir = browserSocketDir(UID, s.runId);
        if (!existsSync(dir)) continue;
        spawnSync(SHIM, ["close", "--all"], {
          env: { PATH: "/usr/bin:/bin", HOME: "/tmp", AGENT_BROWSER_SOCKET_DIR: dir },
          timeout: 15_000,
          stdio: "ignore",
        });
        rmSync(dir, { recursive: true, force: true });
      }
      await t?.dispose();
      await db?.cleanup();
      if (pageDir) rmSync(pageDir, { recursive: true, force: true });
    });

    async function oneRun(text: string): Promise<Seen> {
      const agent = await t.agent();
      const ref = await t.engine.threads.open(t.space, agent.id);
      const sent = await t.engine.threads.send(t.space, ref.threadId, {
        text,
        origin: owner(t.ownerId),
      });
      if (sent.kind !== "started") throw new Error("expected the run to start");
      const outcome = await t.engine.runs.wait(t.space, sent.runId, { timeoutMs: 90_000 });
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "succeeded" });
      const s = seen.find((x) => x.runId === sent.runId);
      expect(s).toBeDefined();
      return s!;
    }

    it("leaves no agent-browser or Chrome of the run behind, and the next run in its slot starts fresh", async () => {
      const first = await oneRun("open the page");
      // While the run was on: its daemon and its Chrome, in the daemon's session.
      expect(first.firstUrl).toBe("about:blank");
      expect(first.session).toContain(first.daemon);
      expect(
        first.commands.some((c) => c.includes("chrome-headless-shell")),
        first.commands.join("\n"),
      ).toBe(true);
      console.log(
        `run 1 while on: ${first.session.length} processes in the daemon's session (${first.session.join(", ")})`,
      );
      // After: none of them, and no socket dir.
      expect(sessionPids(first.daemon)).toEqual([]);
      console.log(
        `run 1 after its end: ${sessionPids(first.daemon).length} processes in that session`,
      );
      expect(first.session.filter((pid) => cmdline(pid) !== "")).toEqual([]);
      expect(existsSync(browserSocketDir(UID, first.runId))).toBe(false);

      const second = await oneRun("open it again");
      expect(second.slot).toBe(first.slot);
      // A fresh browser: a new daemon, on a blank page, not the first run's page.
      expect(second.daemon).not.toBe(first.daemon);
      expect(second.firstUrl).toBe("about:blank");
      expect(sessionPids(second.daemon)).toEqual([]);
      expect(existsSync(browserSocketDir(UID, second.runId))).toBe(false);
    }, 240_000);
  },
);
