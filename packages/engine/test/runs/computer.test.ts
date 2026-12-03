// Which runs are computer runs (agent's computer design, section 2), the broker token's life for
// one run (4.2), and what happens to the agent's commits at its end (8.2). Pure: no database, no
// run user. Fake tokens are made at runtime; none may reach a log line or the run's env.
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunComputer, SpaceRef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { WorkspaceError } from "@polvo/workspaces";
import type { AdoptResult, CheckoutRef } from "@polvo/workspaces";

import { createCredentialBroker } from "../../src/computer/index.js";
import type { BrokerGrant } from "../../src/computer/index.js";
import {
  ADOPT_FAILED,
  BROKER_TOKEN_FILE,
  ComputerRuns,
  adoptAtRunEnd,
  brokerReposOf,
  commitsAtRunEnd,
  decideComputer,
  isOwnerRoutine,
  isOwnerRoutineRun,
  lendBrokerToken,
  senderOnAllowlist,
} from "../../src/runs/computer.js";
import type { ComputerInput } from "../../src/runs/computer.js";

const BOTH: RunComputer = { box: true, credential: true };

/** Every line of section 2 holding, for an owner's message. */
const ok = (o: Partial<ComputerInput> = {}): ComputerInput => ({
  computerOn: true,
  isolation: "users",
  profile: "standard",
  summary: false,
  autonomyOn: true,
  selfTestPassed: true,
  origin: { kind: "owner", spaceOwner: true },
  ...o,
});

describe("the trust table (design 2)", () => {
  it("an owner's message in the app: box and credential", () => {
    expect(decideComputer(ok())).toEqual({ computer: BOTH, reason: null });
  });

  it("a message by someone who is not the space's owner: no, and why", () => {
    const d = decideComputer(ok({ origin: { kind: "owner", spaceOwner: false } }));
    expect(d.computer).toBeNull();
    expect(d.reason).toMatch(/not started by the space's owner/);
  });

  it("a child, helper or report wake-up of a computer run inherits its grants", () => {
    expect(decideComputer(ok({ origin: { kind: "inherited", parent: BOTH } })).computer).toEqual(
      BOTH,
    );
    // A box-only parent (an autofix run, later) never hands its child a credential.
    expect(
      decideComputer(ok({ origin: { kind: "inherited", parent: { box: true, credential: false } } }))
        .computer,
    ).toEqual({ box: true, credential: false });
  });

  it("a descendant of a standard run, or of a run this process does not know: no", () => {
    for (const parent of [null, { box: false, credential: false }]) {
      const d = decideComputer(ok({ origin: { kind: "inherited", parent } }));
      expect(d.computer).toBeNull();
      expect(d.reason).toMatch(/not a computer run/);
    }
  });

  it("a schedule routine the owner wrote and enabled: yes; any other automation: no", () => {
    expect(decideComputer(ok({ origin: { kind: "routine", ownerRoutine: true } })).computer).toEqual(
      BOTH,
    );
    expect(
      decideComputer(ok({ origin: { kind: "routine", ownerRoutine: false } })).computer,
    ).toBeNull();
  });

  describe("whose routine it is (review M1)", () => {
    const OWNER = "user-owner";
    const MEMBER = "user-member";
    const routine = (o: Partial<Parameters<typeof isOwnerRoutine>[0] & object> = {}) => ({
      enabled: true,
      deletedAt: null,
      triggerType: "core.schedule",
      sourcePlugin: null,
      updatedBy: OWNER,
      enabledBy: OWNER,
      ...o,
    });

    it("written and switched on by the owner: yes", () => {
      expect(isOwnerRoutine(routine(), OWNER)).toBe(true);
    });

    it("created by a member (saved and switched on by them): no", () => {
      expect(isOwnerRoutine(routine({ updatedBy: MEMBER, enabledBy: MEMBER }), OWNER)).toBe(false);
    });

    it("the owner's routine, edited by a member while on: no", () => {
      expect(isOwnerRoutine(routine({ updatedBy: MEMBER }), OWNER)).toBe(false);
    });

    it("the owner's routine, switched on by a member: no", () => {
      expect(isOwnerRoutine(routine({ enabledBy: MEMBER }), OWNER)).toBe(false);
    });

    it("a member's copy, later switched on by the owner: no until the owner saves it", () => {
      expect(isOwnerRoutine(routine({ updatedBy: MEMBER }), OWNER)).toBe(false);
    });

    it("saved or switched on by the system (no one recorded): no", () => {
      expect(isOwnerRoutine(routine({ updatedBy: null }), OWNER)).toBe(false);
      expect(isOwnerRoutine(routine({ enabledBy: null }), OWNER)).toBe(false);
    });

    it("installed from the core catalog (the Market), saved and switched on by the owner: yes", () => {
      expect(isOwnerRoutine(routine({ sourcePlugin: "bundles" }), OWNER)).toBe(true);
      // Installed, never saved or switched on by a person: no.
      expect(isOwnerRoutine(routine({ sourcePlugin: "bundles", updatedBy: null }), OWNER)).toBe(false);
      expect(isOwnerRoutine(routine({ sourcePlugin: "bundles", enabledBy: MEMBER }), OWNER)).toBe(false);
    });

    it("off, deleted, not a schedule, a plugin's, or missing: no", () => {
      expect(isOwnerRoutine(routine({ enabled: false }), OWNER)).toBe(false);
      expect(isOwnerRoutine(routine({ deletedAt: new Date() }), OWNER)).toBe(false);
      expect(isOwnerRoutine(routine({ triggerType: "core.manual" }), OWNER)).toBe(false);
      expect(isOwnerRoutine(routine({ sourcePlugin: "github" }), OWNER)).toBe(false);
      expect(isOwnerRoutine(null, OWNER)).toBe(false);
    });
  });

  describe("which run of the owner's routine (review N1, N2)", () => {
    const OWNER = "user-owner";
    const MEMBER = "user-member";
    const row = (o: Record<string, unknown> = {}) => ({
      enabled: true,
      deletedAt: null,
      triggerType: "core.schedule",
      sourcePlugin: null,
      updatedBy: OWNER,
      enabledBy: OWNER,
      contentHash: "h-owner",
      ...o,
    });
    const run = (o: Record<string, unknown> = {}) => ({
      automationId: "a1",
      triggerType: "core.schedule",
      retryOf: null,
      firedBy: null,
      routineUpdatedBy: OWNER,
      routineEnabledBy: OWNER,
      routineHash: "h-owner",
      ...o,
    });

    it("fired by its schedule, copied from the owner's routine: yes", () => {
      expect(isOwnerRoutineRun(row(), run(), OWNER)).toBe(true);
    });

    it("a member's Run now or Retry: no; the owner's: yes", () => {
      const manual = { triggerType: "core.manual" };
      expect(isOwnerRoutineRun(row(), run({ ...manual, firedBy: MEMBER }), OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row(), run({ ...manual, firedBy: OWNER }), OWNER)).toBe(true);
      // A retry of a schedule run keeps the schedule's trigger type; the retrier decides.
      const retry = { retryOf: "r0" };
      expect(isOwnerRoutineRun(row(), run({ ...retry, firedBy: MEMBER }), OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row(), run({ ...retry, firedBy: null }), OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row(), run({ ...retry, firedBy: OWNER }), OWNER)).toBe(true);
      // A hand start with nobody recorded (a run from before the column): no.
      expect(isOwnerRoutineRun(row(), run({ ...manual, firedBy: null }), OWNER)).toBe(false);
    });

    it("a member's snapshot, waiting while the owner saves the routine again: no", () => {
      // The member edited and pressed Run now; the run copied their graph. The owner then saved,
      // so the row is the owner's again, but the run still executes the member's copy.
      const fired = run({
        triggerType: "core.manual",
        firedBy: OWNER,
        routineUpdatedBy: MEMBER,
        routineHash: "h-member",
      });
      expect(isOwnerRoutineRun(row(), fired, OWNER)).toBe(false);
      // Same with only the hash telling the copies apart.
      expect(isOwnerRoutineRun(row(), run({ routineHash: "h-member" }), OWNER)).toBe(false);
    });

    it("a run resumed after a restart keeps its recorded facts", () => {
      // Resuming reads the same run row; nothing is recorded again from the routine.
      const waited = run({ routineUpdatedBy: MEMBER });
      expect(isOwnerRoutineRun(row(), waited, OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row(), run(), OWNER)).toBe(true);
    });

    it("nothing recorded, no run, or the routine is no longer the owner's: no", () => {
      expect(isOwnerRoutineRun(row(), run({ routineHash: null }), OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row({ contentHash: null }), run({ routineHash: null }), OWNER)).toBe(
        false,
      );
      expect(isOwnerRoutineRun(row(), run({ routineEnabledBy: null }), OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row(), null, OWNER)).toBe(false);
      expect(isOwnerRoutineRun(null, run(), OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row({ updatedBy: MEMBER }), run(), OWNER)).toBe(false);
      expect(isOwnerRoutineRun(row({ enabled: false }), run(), OWNER)).toBe(false);
    });
  });

  it("a channel message: only a sender on the plugin's allowlist (design 19)", () => {
    expect(
      decideComputer(ok({ origin: { kind: "channel", senderTrusted: false } })).computer,
    ).toBeNull();
    expect(decideComputer(ok({ origin: { kind: "channel", senderTrusted: true } })).computer).toEqual(
      BOTH,
    );
  });

  describe("the channel sender allowlist (design 19)", () => {
    const LIST = ["U0OWNER", "U0FRIEND"];

    it("a listed sender: yes", () => {
      expect(senderOnAllowlist("U0OWNER", LIST)).toBe(true);
      expect(senderOnAllowlist("U0FRIEND", LIST)).toBe(true);
    });

    it("an unlisted sender: no, and the run says why", () => {
      expect(senderOnAllowlist("U0STRANGER", LIST)).toBe(false);
      const d = decideComputer(ok({ origin: { kind: "channel", senderTrusted: false } }));
      expect(d.computer).toBeNull();
      expect(d.reason).toMatch(/not on the channel's list of trusted senders/);
    });

    it("an empty or missing list: nobody", () => {
      expect(senderOnAllowlist("U0OWNER", [])).toBe(false);
      expect(senderOnAllowlist("U0OWNER", undefined)).toBe(false);
    });

    it("a spoofed display name or a near match is not the id", () => {
      // A stranger who named themselves after a listed id still carries their own id.
      expect(senderOnAllowlist("U0STRANGER", ["U0OWNER"])).toBe(false);
      for (const fake of ["u0owner", " U0OWNER", "U0OWNER ", "U0OWNER2", "U0OWN", "@U0OWNER"])
        expect(senderOnAllowlist(fake, LIST)).toBe(false);
    });

    it("no sender id (a queued message after a restart): no", () => {
      expect(senderOnAllowlist(undefined, LIST)).toBe(false);
      expect(senderOnAllowlist("", ["", ...LIST])).toBe(false);
    });
  });

  it("an untrusted run (a GitHub review or a fix on someone's pull request): never", () => {
    expect(decideComputer(ok({ profile: "untrusted" }))).toEqual({ computer: null, reason: null });
  });

  it("a summary, a writeup or a hand-over ask: never", () => {
    expect(decideComputer(ok({ summary: true }))).toEqual({ computer: null, reason: null });
  });

  it("development mode (POLVO_ISOLATION=none): never, whatever else holds", () => {
    expect(decideComputer(ok({ isolation: "none" }))).toEqual({ computer: null, reason: null });
  });

  it("the switch off (the default): never, and says nothing", () => {
    expect(decideComputer(ok({ computerOn: false }))).toEqual({ computer: null, reason: null });
  });

  it("not working without asking (the gate or the run-env claim said no): never, and why", () => {
    const d = decideComputer(ok({ autonomyOn: false }));
    expect(d.computer).toBeNull();
    expect(d.reason).toMatch(/^Working in this chat's folder, where it can run commands\./);
    expect(d.reason).toMatch(/Work without asking/);
  });

  it("untrusted, a summary, the switch off or development mode stay silent with autonomy off too", () => {
    for (const over of [
      { profile: "untrusted" as const },
      { summary: true },
      { computerOn: false },
      { isolation: "none" as const },
    ])
      expect(decideComputer(ok({ ...over, autonomyOn: false }))).toEqual({
        computer: null,
        reason: null,
      });
  });

  it("the computer self-test not passed (G1, G2): no, and why", () => {
    const d = decideComputer(ok({ selfTestPassed: false }));
    expect(d.computer).toBeNull();
    expect(d.reason).toMatch(/self-test/);
  });

  it("an origin nobody looked up: never", () => {
    expect(decideComputer(ok({ origin: null })).computer).toBeNull();
  });

  it("each grant is a copy: the decision never hands out a shared object", () => {
    const a = decideComputer(ok()).computer!;
    a.credential = false;
    expect(decideComputer(ok()).computer).toEqual(BOTH);
  });
});

describe("ComputerRuns", () => {
  it("remembers a run's grants for its descendants, and forgets on request", () => {
    const runs = new ComputerRuns();
    runs.remember("lead", BOTH);
    expect(runs.of("lead")).toEqual(BOTH);
    expect(runs.of("other")).toBeNull();
    expect(runs.of(null)).toBeNull();
    runs.forget("lead");
    expect(runs.of("lead")).toBeNull();
  });

  it("is bounded: the oldest go first", () => {
    const runs = new ComputerRuns(2);
    runs.remember("a", BOTH);
    runs.remember("b", BOTH);
    runs.remember("c", BOTH);
    expect(runs.of("a")).toBeNull();
    expect(runs.of("c")).toEqual(BOTH);
  });
});

describe("the broker grant of a run", () => {
  it("lends for each folder with a GitHub remote: its push credential, else the space's token", () => {
    expect(
      brokerReposOf(
        [
          { remoteUrl: "https://github.com/Polvera/polvo.git", pushCredentialId: "push-1" },
          { remoteUrl: "git@github.com:Polvera/site.git", pushCredentialId: null },
          { remoteUrl: "https://gitlab.com/a/b.git", pushCredentialId: "push-2" },
          { remoteUrl: null, pushCredentialId: "push-3" },
          null,
        ],
        "slot",
      ),
    ).toEqual([
      { repo: "Polvera/polvo", credentialId: "push-1" },
      { repo: "Polvera/site", credentialId: "slot" },
    ]);
  });

  it("no GitHub connected and no push credential: nothing", () => {
    expect(
      brokerReposOf([{ remoteUrl: "https://github.com/a/b", pushCredentialId: null }], null),
    ).toEqual([]);
  });
});

describe("the broker token's life for one run (design 4.2)", () => {
  const SPACE = { id: "space-a", schemaName: "space_a" } as SpaceRef;
  const FAKE = `fake-gh-${randomBytes(8).toString("hex")}`;
  const log = createMemoryLogger();
  const broker = createCredentialBroker({
    lend: (_space, _id, _host, fn) => fn({ username: "x-access-token", token: FAKE }),
    audit: { record: () => Promise.resolve() },
    redactor: { redactError: (e) => String(e) },
    log,
  });
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "polvo-computer-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const grant = (computer: RunComputer, untrusted = false): BrokerGrant => ({
    space: SPACE,
    runId: "run-1",
    agentId: "agent-1",
    computer,
    untrusted,
    repos: [{ repo: "Polvera/polvo", credentialId: "cred" }],
    defaultCredentialId: "cred",
  });

  it("issued on start: a 0600 file in the run folder, the env names the file only", async () => {
    const lent = await lendBrokerToken({
      broker,
      grant: grant(BOTH),
      runDir: dir,
      runAs: null,
      url: "http://127.0.0.1:4421",
    });
    expect(lent).not.toBeNull();
    const file = join(dir, BROKER_TOKEN_FILE);
    expect(lent!.env).toEqual({ url: "http://127.0.0.1:4421", tokenFile: file });
    const token = await readFile(file, "utf8");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(broker.size).toBe(1);
    // The GitHub token itself is nowhere in what the run is given.
    expect(JSON.stringify(lent!.env)).not.toContain(FAKE);

    // Revoked at the end: the token is dead (its file goes with the run folder).
    lent!.close();
    expect(broker.size).toBe(0);
    lent!.close();
    expect(JSON.stringify(log.entries)).not.toContain(FAKE);
  });

  it("a second attempt of the same run (the fresh-chat retry) replaces the file", async () => {
    const first = await lendBrokerToken({
      broker,
      grant: grant(BOTH),
      runDir: dir,
      runAs: null,
      url: "http://127.0.0.1:4421",
    });
    const before = await readFile(join(dir, BROKER_TOKEN_FILE), "utf8");
    // The runner closes the first attempt's network before the second; even without that, the
    // file is replaced, never appended to or refused.
    const second = await lendBrokerToken({
      broker,
      grant: grant(BOTH),
      runDir: dir,
      runAs: null,
      url: "http://127.0.0.1:4421",
    });
    const after = await readFile(join(dir, BROKER_TOKEN_FILE), "utf8");
    expect(after).not.toBe(before);
    first!.close();
    second!.close();
    expect(broker.size).toBe(0);
  });

  it("box only (an autofix run) or untrusted: no token, no file", async () => {
    await rm(join(dir, BROKER_TOKEN_FILE), { force: true });
    for (const g of [grant({ box: true, credential: false }), grant(BOTH, true)]) {
      const lent = await lendBrokerToken({
        broker,
        grant: g,
        runDir: dir,
        runAs: null,
        url: "http://127.0.0.1:4421",
      });
      expect(lent).toBeNull();
      await expect(stat(join(dir, BROKER_TOKEN_FILE))).rejects.toThrow();
    }
    expect(broker.size).toBe(0);
  });

  it("a file that cannot be written revokes the token it was for", async () => {
    await expect(
      lendBrokerToken({
        broker,
        grant: grant(BOTH),
        runDir: join(dir, "missing"),
        runAs: null,
        url: "http://127.0.0.1:4421",
      }),
    ).rejects.toThrow();
    expect(broker.size).toBe(0);
  });
});

describe("the agent's commits at run end (design 8.2)", () => {
  const ref = { checkoutPath: "/x", mirrorPath: "/m", branch: "agent/x" } as CheckoutRef;
  const result = (o: Partial<AdoptResult> = {}): AdoptResult => ({
    adopted: true,
    commits: 2,
    rewritten: false,
    tipSha: "a".repeat(40),
    ...o,
  });

  it("a computer run's are adopted; a standard or untrusted run's are folded, as before", () => {
    expect(commitsAtRunEnd(BOTH)).toBe("adopt");
    expect(commitsAtRunEnd({ box: true, credential: false })).toBe("adopt");
    expect(commitsAtRunEnd(null)).toBe("fold");
    expect(commitsAtRunEnd(undefined)).toBe("fold");
    expect(commitsAtRunEnd({ box: false, credential: false })).toBe("fold");
  });

  it("adopted: nothing said; a rewrite is said", async () => {
    const said: string[] = [];
    const errors: unknown[] = [];
    const quiet = await adoptAtRunEnd(
      { adoptAgentCommits: () => Promise.resolve(result()) },
      ref,
      (m) => said.push(m),
      (e) => errors.push(e),
    );
    expect(quiet?.commits).toBe(2);
    expect(said).toEqual([]);
    await adoptAtRunEnd(
      { adoptAgentCommits: () => Promise.resolve(result({ rewritten: true })) },
      ref,
      (m) => said.push(m),
      (e) => errors.push(e),
    );
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/rewrote/);
    expect(errors).toEqual([]);
  });

  it("refused, too large or outside the folder: said plainly, nothing undone, never thrown", async () => {
    for (const code of ["refused", "toolarge", "confinement"] as const) {
      const said: string[] = [];
      const errors: unknown[] = [];
      const r = await adoptAtRunEnd(
        { adoptAgentCommits: () => Promise.reject(new WorkspaceError(code, "no")) },
        ref,
        (m) => said.push(m),
        (e) => errors.push(e),
      );
      expect(r).toBeNull();
      expect(said).toEqual([ADOPT_FAILED[code]]);
      expect(errors).toEqual([]);
    }
  });

  it("any other failure is logged and said, never thrown", async () => {
    const said: string[] = [];
    const errors: unknown[] = [];
    const r = await adoptAtRunEnd(
      { adoptAgentCommits: () => Promise.reject(new Error("disk")) },
      ref,
      (m) => said.push(m),
      (e) => errors.push(e),
    );
    expect(r).toBeNull();
    expect(errors).toHaveLength(1);
    expect(said[0]).toMatch(/could not be taken/);
  });
});
