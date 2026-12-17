// What a run is given: its environment (design 8.4), the extensions' guides, its HOME and run
// folder, and the request the harness starts from. `buildRequest` also decides the work-without-
// asking gate (design 9.3) and the agent's computer (design 2) and opens the run's network, its
// granted keys' credential proxy grants included (#394).
import { randomBytes } from "node:crypto";
import { chmod, chown, mkdir, rmdir } from "node:fs/promises";
import path from "node:path";

import { buildHarnessEnv } from "@polvo/kernel/harness";
import type { RunRequest, SpaceRef } from "@polvo/kernel";
import {
  getAgent,
  getSegment,
  lastContextLimitTokens,
  lastRunCompacted,
  listAgentSkills,
  listSessionMessages,
  listSessionRuns,
} from "@polvo/db";
import type { Agent, Message, Session } from "@polvo/db";
import {
  attachmentPromptLine,
  MEMORY_INDEX_FILE,
  memoryLogDate,
  SHARED_INDEX_FILE,
  SHARED_INDEX_MAX_BYTES,
  SHARED_INDEX_MAX_LINES,
  strippedNotice,
} from "@polvo/workspaces";

import { harnessCostCap } from "../budget/index.js";
import type { SpaceRuntime } from "../core/context.js";
import { computerToolNames, runPrEnv } from "../computer/index.js";
import { egressPolicy } from "../egress/index.js";
import { fixRemoteBranch } from "../publish.js";
import type { RunScope } from "../tools/scope.js";
import { approvalsAskGate, decideRunAutonomy, refusedMessage } from "./autonomy.js";
import { decideComputer } from "./computer.js";
import { NO_CREDENTIAL_PROXY, grantRunCredentials } from "./credential-proxy.js";
import type { Active, BuiltRequest, RequestInput, RunCtx, RunOps } from "./ctx.js";
import { ensureHarnessState } from "./harness-state.js";
import {
  MEMORY_FILES_LISTED,
  nowLine,
  runContext,
  runInstructions,
  untrustedInstructions,
} from "./instructions.js";
import type { FolderSnapshot, IndexHead } from "./instructions.js";
import { processLimitsFor } from "./limits.js";
import { maskKeyRuns } from "./memory.js";
import { TAIL_RECENT_ITEM_MAX, boundTailTurns, recordItems, tailMaxChars } from "./record.js";
import { makeRunTmp } from "./run-dir.js";
import { portBaseOf } from "./slots.js";
import { prepareAuthorityDir, trustedSandboxOf } from "./trusted.js";
import { defaultHomeOps, freshUntrustedHome, untrustedHomeOf } from "./untrusted-home.js";

/** A chat's own branch and the `polvo/*` name it is pushed under (#530). */
const ownBranchNames = (branch: string | null | undefined): string[] =>
  branch ? [...new Set([branch, fixRemoteBranch(branch)])] : [];

export function createRequestOps(
  c: RunCtx,
): Pick<RunOps, "extraEnvOf" | "guidesOf" | "removeUntrustedHome" | "runDirOps" | "buildRequest"> {
  const { r, deps, log, now, envGuard } = c;
  const { spaces } = r;
  const { config, workspaces, redactor } = deps;
  const { active, envProviders } = c.state;
  /**
   * The verbatim tail of a segment the engine's compaction opened (#554): the newest whole turns
   * of the segment before it, then what this segment has said so far, bounded together
   * (`boundTailTurns`) so the older turns age out as the new segment grows. Null when this segment
   * did not start from a compaction, or there is nothing to carry.
   */
  async function compactionTail(
    space: SpaceRef,
    session: Session,
    runId: string,
    contextWindow: () => Promise<number | null>,
  ): Promise<string | null> {
    if (session.startedReason !== "compact" || !session.threadId || (session.segmentIndex ?? 0) < 1)
      return null;
    const prev = await getSegment(space, session.threadId, (session.segmentIndex ?? 0) - 1);
    if (!prev) return null;
    const names = new Map<string, string>();
    const itemsOf = async (id: string, currentRunId: string | null) => {
      const messages: Message[] = await listSessionMessages(space, id);
      for (const m of messages) {
        if (m.authorKind !== "agent" || !m.authorRef || names.has(m.authorRef)) continue;
        const agent = await getAgent(space, m.authorRef);
        if (agent) names.set(agent.id, agent.name);
      }
      return recordItems({
        messages,
        runs: await listSessionRuns(space, id),
        currentRunId,
        itemMax: TAIL_RECENT_ITEM_MAX,
        agentNames: names,
        redact: (t) => redactor.redact(t),
      });
    };
    const lines = [...(await itemsOf(prev.id, null)), ...(await itemsOf(session.id, runId))];
    if (lines.length === 0) return null;
    // The model's window, else the one the segment before reported (#554), else the default.
    const window =
      (await contextWindow()) ?? (await lastContextLimitTokens(space, prev.id).catch(() => null)); // ignore: default window
    return boundTailTurns(lines, tailMaxChars(window)).lines.join("\n");
  }

  /**
   * The run's own variables (design 8.4): its slot and port base, then each provider's result in
   * the order they were added. A provider that throws is logged and adds nothing. A helper takes
   * exactly its caller's, and no provider is called for it.
   */
  async function extraEnvOf(a: Active): Promise<Record<string, string> | null> {
    if (a.helper) {
      const parent = active.get(a.internal.parent!.runId);
      return parent?.extraEnv ? { ...parent.extraEnv } : null;
    }
    const slot = a.slot!;
    const extra: Record<string, string> = {
      // The browser's socket dir is per run (#373): the run's end closes what is in it.
      POLVO_RUN_ID: a.run.id,
      POLVO_RUN_SLOT: String(slot),
      POLVO_PORT_BASE: String(portBaseOf(slot)),
    };
    for (const fn of [...envProviders]) {
      try {
        Object.assign(
          extra,
          await fn({ space: a.space, runId: a.run.id, sessionId: a.session.id, slot, log: a.log }),
        );
      } catch (err) {
        log.error(
          { spaceId: a.space.id, runId: a.run.id, err },
          "an env provider failed; the run starts without its variables",
        );
      }
    }
    return extra;
  }

  /** The extensions' `guide` texts for this run, in order; empty ones and throws add nothing. */
  async function guidesOf(scope: RunScope): Promise<string[]> {
    const out: string[] = [];
    for (const ext of r.extensions.all()) {
      if (!ext.guide) continue;
      try {
        const text = await ext.guide(scope);
        if (text && text.trim()) out.push(text);
      } catch (err) {
        log.error(
          { spaceId: scope.space.id, runId: scope.runId, extension: ext.name, err },
          "an extension's guide failed",
        );
      }
    }
    return out;
  }

  /**
   * The memory a harness conversation starts with (agent memory design 2.3, 2.4, 3.1): the agent's
   * folder and the space's shared `_shared/`, each listed (`listMemory`) and with the head of its
   * index file (`MEMORY.md`, `INDEX.md`), read as the run user and redacted; for the agent's folder,
   * its daily log files counted apart and the log's last lines (`readMemoryLog`, #679). Read for the first run
   * of a conversation, and for the first after the harness compacted it by itself (the snapshot may
   * be summarised away, and the compaction rewrote the cached prefix anyway). Never for an
   * untrusted run (no memory folder) or a short ask. A read or a listing that fails is logged and
   * leaves only its own part out: it never fails the run.
   */
  async function indexesOf(p: {
    space: SpaceRef;
    session: Pick<Session, "id">;
    agent: Pick<Agent, "id">;
    runId: string;
    runAs: SpaceRuntime["runAs"];
    memoryDir: string | null;
    knowledgeDir: string | null;
    conversationId: string | null;
    summary: boolean;
  }): Promise<{ memory: FolderSnapshot | null; knowledge: FolderSnapshot | null }> {
    const none = { memory: null, knowledge: null };
    if (!p.memoryDir || p.summary) return none;
    if (p.conversationId !== null) {
      const compacted = await lastRunCompacted(p.space, p.session.id, p.runId).catch(
        (err: unknown) => {
          log.warn(
            { spaceId: p.space.id, runId: p.runId, err },
            "could not tell whether the last run compacted its conversation; no memory index",
          );
          return false;
        },
      );
      if (!compacted) return none;
    }
    const warn = (err: unknown, msg: string) =>
      log.warn({ spaceId: p.space.id, runId: p.runId, agentId: p.agent.id, err }, msg);
    /** The index's head, empty when missing or empty; null when the read failed. */
    const read = async (
      dir: string,
      caps: { file: string; maxLines: number; maxBytes: number } | null,
      failed: string,
    ): Promise<IndexHead | null> => {
      try {
        const got = await workspaces.readMemoryIndex({ dir, runAs: p.runAs, ...caps });
        return got
          ? { ...got, text: redactor.redact(got.text) }
          : { text: "", truncated: false, totalLines: 0, totalBytes: 0 };
      } catch (err) {
        warn(err, failed);
        return null;
      }
    };
    /**
     * The folder's files, listed as the run user (`listMemory`: links never followed): the index
     * file first, then the most recently changed, chosen from all the walk found, the first
     * `MEMORY_FILES_LISTED` names redacted. Null when the listing failed.
     */
    const list = async (dir: string, first: string, failed: string, daily = false) => {
      try {
        const got = await workspaces.listMemory({
          dir,
          runAs: p.runAs,
          maxFiles: MEMORY_FILES_LISTED,
          order: "newest",
          first,
          // The daily log is one line, not a list that pushes every other file out.
          ...(daily ? { aside: (f: string) => memoryLogDate(f) !== null } : {}),
        });
        const days = (got.aside ?? []).map((f) => memoryLogDate(f.path)!).sort();
        return {
          files: got.files.map((f) => ({
            path: redactor.redact(f.path),
            bytes: f.bytes,
            modifiedAt: f.modifiedAt,
          })),
          more: Math.max(0, got.totalFiles - got.files.length),
          partial: got.partial,
          dailyLogs: days.length
            ? { count: days.length, first: days[0]!, last: days.at(-1)! }
            : null,
        };
      } catch (err) {
        warn(err, failed);
        return { files: null, more: 0, partial: false, dailyLogs: null };
      }
    };
    /**
     * The daily log's last lines, redacted: each file's text whole, before it is split into lines
     * and a line is cut, so a key's body lines and a token across the cut are masked too. Empty
     * when there are none or the read failed.
     */
    const logTail = async (dir: string) => {
      try {
        return await workspaces.readMemoryLog({
          dir,
          runAs: p.runAs,
          mask: (text) => maskKeyRuns(redactor.redact(text).split("\n")).join("\n"),
        });
      } catch (err) {
        warn(err, "could not read the agent's daily log; the run starts without it");
        return [];
      }
    };
    const memoryDir = p.memoryDir;
    const knowledgeDir = p.knowledgeDir;
    const [index, files, tail, sharedIndex, sharedFiles] = await Promise.all([
      read(memoryDir, null, "could not read the agent's MEMORY.md; the run starts without it"),
      list(
        memoryDir,
        MEMORY_INDEX_FILE,
        "could not list the agent's memory folder; the run starts without the list",
        true,
      ),
      logTail(memoryDir),
      knowledgeDir
        ? read(
            knowledgeDir,
            {
              file: SHARED_INDEX_FILE,
              maxLines: SHARED_INDEX_MAX_LINES,
              maxBytes: SHARED_INDEX_MAX_BYTES,
            },
            "could not read the space's shared INDEX.md; the run starts without it",
          )
        : null,
      knowledgeDir
        ? list(
            knowledgeDir,
            SHARED_INDEX_FILE,
            "could not list the space's shared folder; the run starts without the list",
          )
        : null,
    ]);
    return {
      memory: { dir: memoryDir, index, ...files, logTail: tail },
      knowledge:
        knowledgeDir && sharedFiles
          ? { dir: knowledgeDir, index: sharedIndex, ...sharedFiles }
          : null,
    };
  }

  // --- executing ----------------------------------------------------------------------------

  const untrustedHome = (runId: string) => untrustedHomeOf(config.dataDir, runId);

  /**
   * An untrusted run's HOME, emptied as the run user (`removeDirectory`: never a recursive delete
   * by the host, review N1), then its folder, the host's alone, with `rmdir`.
   */
  async function removeUntrustedHome(runId: string, runAs: SpaceRuntime["runAs"]): Promise<void> {
    const home = untrustedHome(runId);
    await workspaces.removeDirectory({ path: home, runAs });
    await rmdir(path.dirname(home)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
  }

  // R-02: <runId>/ carries the space's group too, else the pool user cannot reach its HOME. One
  // an earlier attempt left goes as the run user first.
  const freshHome = (rt: SpaceRuntime, runId: string): Promise<string> =>
    freshUntrustedHome(config.dataDir, runId, rt.gid, {
      ...defaultHomeOps(),
      rm: () => removeUntrustedHome(runId, rt.runAs),
    });

  /** `removeRunDir`'s removal as the run user; what stays is logged. */
  const runDirOps = (runId: string) => ({
    removeDirectory: (o: { path: string; runAs: SpaceRuntime["runAs"] }) =>
      workspaces.removeDirectory(o),
    left: (name: string, code: string) =>
      log.warn(
        { spaceId: active.get(runId)?.space.id, runId, name, code },
        "a run folder entry could not be removed",
      ),
  });

  async function buildRequest(
    a: Pick<Active, "space" | "rt" | "session" | "agent">,
    x: RequestInput,
  ): Promise<BuiltRequest> {
    const { space, rt } = a;
    const log = c.log.child({ spaceId: space.id });
    const untrusted = x.untrusted ?? null;
    // S-03: an untrusted run (users mode) gets a HOME of its own, empty, removed at its end: no
    // tool cache, login or history of the space's other runs. In development the CLI's login
    // lives in the real HOME, so isolation rests on the profile alone (§6.4).
    const home =
      untrusted && config.isolation === "users"
        ? await freshHome(rt, x.runId)
        : await spaces.ensureHome(rt);
    // The agent's own folder in the space's HOME (sandcrab adoption Q9): tidiness, not a wall, as
    // every agent of the space runs as the same user (`ensureAgentDir`). Never for an untrusted
    // run. One that cannot be made is left out; the run goes on without it.
    const agentDir = untrusted
      ? null
      : await workspaces
          .ensureAgentDir({ home, agentSlug: a.agent.slug, runAs: rt.runAs, gid: rt.gid })
          .catch((err: unknown) => {
            log.warn(
              { runId: x.runId, err },
              "the agent's folder in the space's HOME could not be made",
            );
            return null;
          });
    const runDir = spaces.paths(rt).runDir(x.runId);
    // S-03: the harness group may enter the run folder but not list it; the files in it are the
    // run user's alone (the harness writes them 0600).
    await mkdir(runDir, { recursive: true, mode: 0o710 });
    await chmod(runDir, 0o710);
    if (rt.gid !== null)
      await chown(runDir, process.getuid?.() ?? 0, rt.gid).catch((err: unknown) =>
        log.warn({ err, runId: x.runId }, "could not give the run folder the space's group"),
      );
    // Users isolation: a TMPDIR of the run's own, never the /tmp every space and polvo share.
    const tmpdir =
      config.isolation === "users" && rt.runAs ? await makeRunTmp(runDir, rt.runAs) : null;
    // What a harness keeps across runs (a chat store): never for an untrusted run. A folder that
    // cannot be made leaves the field out; the harness then keeps no state, or its old place.
    const stateDir = untrusted
      ? null
      : await ensureHarnessState(spaces.paths(rt).harnessState, rt.gid).catch((err: unknown) => {
          log.warn({ runId: x.runId, err }, "the space's harness state folder could not be made");
          return null;
        });

    // Extra folders (the session's checkouts of the agent's other workspaces): only for a harness
    // that can be given them, never for an untrusted run.
    const extras = !untrusted && x.harness.capabilities.extraDirs === true ? x.workdir.extras : [];
    // Untrusted: network off whatever the workspace says (§6.1.4). One process reaches every
    // folder it is given, so the network is on only when each of them allows it. A computer run
    // has it on whatever the folders say (design 3.6); decided below.
    const folderNetwork: "on" | "off" = untrusted
      ? "off"
      : extras.some((e) => e.workspace.network !== "on")
        ? "off"
        : x.workdir.workspace
          ? x.workdir.workspace.network === "on"
            ? "on"
            : "off"
          : config.scratchNetwork
            ? "on"
            : "off";
    // S-01: the harness's credential stays host-side when it can be proxied; the child gets a
    // per-run token for the local model proxy instead, revoked with the run's network.
    let modelProxy: RunRequest["modelProxy"] = null;
    let closeModel = () => {};
    const mp = r.modelProxy;
    if (mp?.available() && x.harness.withUpstreamAuth) {
      // The harness lends its credential to the grant: only the per-run token comes back.
      const token = await x.harness
        .withUpstreamAuth((upstream) => mp.grant(upstream, x.runId))
        .catch((err: unknown) => {
          log.warn({ runId: x.runId, err }, "no upstream credential");
          return null;
        });
      if (token) {
        modelProxy = { url: mp.url(), token };
        closeModel = () => mp.revoke(token);
      }
    }
    // Untrusted: nothing carried in (no skills, memory or earlier conversation) and no app tools.
    const skills = untrusted
      ? []
      : (x.pinnedSkills ??
        (await listAgentSkills(space, a.agent.id)).map((s) => ({
          name: s.name,
          description: s.description,
          body: s.body,
          ...(Array.isArray(s.files) && s.files.length > 0
            ? { files: s.files as { path: string; content: string }[] }
            : {}),
        })));
    const mcp = untrusted ? null : x.mcp;
    const memoryDir = untrusted ? null : x.workdir.memoryDir;
    // The space's shared folder: with the agent's own, never without it.
    const knowledgeDir = untrusted || !memoryDir ? null : x.workdir.knowledgeDir;
    // The mirrors the checkouts borrow their objects from: read-only, for a sandbox launcher.
    const mirrorDirs = [x.workdir.checkout, ...extras.map((e) => e.checkout)]
      .filter((c) => c !== null)
      .map((c) => c.mirrorPath);
    const conversationId =
      !untrusted && x.harness.capabilities.resume ? a.session.conversationId : null;
    // A fresh harness conversation in a session with earlier turns: they come along as a record.
    // (A summary ask resumes the conversation, so it never gets here with a null id.)
    // After the engine's compaction, the newest turns of the segment before come too, verbatim.
    const window = async () => {
      const models = await x.harness.models().catch((err: unknown) => {
        log.warn({ err, runId: x.runId }, "could not list the harness's models for the tail");
        return [];
      });
      return models.find((m) => m.id === x.model)?.contextWindowTokens ?? null;
    };
    const tail =
      !untrusted && conversationId === null
        ? await compactionTail(space, a.session, x.runId, window)
        : null;
    const record =
      tail ??
      (!untrusted && conversationId === null
        ? await c.ops.conversationRecord(space, a.session.id, x.runId)
        : null);
    const indexes = await indexesOf({
      space,
      session: a.session,
      agent: a.agent,
      runId: x.runId,
      runAs: rt.runAs,
      memoryDir,
      knowledgeDir,
      conversationId,
      summary: x.summary === true,
    });
    const typed =
      x.attachments.length > 0
        ? `${x.prompt}\n\n${attachmentPromptLine(x.attachments.map((f) => f.path))}`
        : x.prompt;
    // Voice calls since the agent's last turn (voice calls plan §7): in front of the owner's
    // message, in what the harness receives only. Never for an untrusted run.
    const prompt = x.carried && !untrusted ? `${x.carried.block}\n\n${typed}` : typed;
    // The instructions, the network and the env are filled in once the gate and the computer
    // decision are known: neither reads them.
    const req: RunRequest = {
      runId: x.runId,
      prompt,
      attachments: x.attachments,
      workdir: x.workdir.path,
      home,
      memoryDir,
      knowledgeDir,
      ...(extras.length > 0 ? { extraDirs: extras.map((e) => e.path) } : {}),
      ...(mirrorDirs.length > 0 ? { mirrorDirs } : {}),
      runDir,
      ...(stateDir ? { stateDir } : {}),
      conversationId,
      model: x.model,
      instructions: "",
      skills,
      mcp,
      permission: untrusted ? untrusted.mode : "edit",
      ...(untrusted ? { profile: "untrusted" as const } : {}),
      ...(modelProxy ? { modelProxy } : {}),
      network: false,
      env: {},
      limits: {
        ...(x.limits ?? config.limits),
        maxCostMicrousd: harnessCostCap(x.billing ?? { mode: "metered" }, x.capMicrousd),
      },
      priorCostMicrousd: x.priorCostMicrousd,
      // The agent's own compaction target (#644); without one the harness uses the model's.
      ...(a.agent.compactAtPct !== null ? { compactAtPct: a.agent.compactAtPct } : {}),
      runAs: rt.runAs,
    };
    // W12: prlimit caps on every run with a run user (design 9.1), autonomous or not.
    const processLimits = processLimitsFor(config, rt.runAs);
    if (processLimits) req.processLimits = processLimits;
    // Work without asking (design 9.3): the engine's gate, never the plugin's. Fails closed, and
    // never without the model proxy's grant or the limits. The setting is read now, not from the
    // row loaded when the run was queued: turning it off reaches every run that has not started
    // yet, and the fresh-chat retry. A run already working keeps it until it ends.
    let settingNote: string | null = null;
    const agentSetting = x.summary
      ? false
      : await getAgent(space, a.agent.id).then(
          (row) => row?.autonomy === true && !row.deletedAt,
          (err: unknown) => {
            // The setting the run was queued with, never a quiet "off": one failed read must not
            // turn this message into a different kind of run than its neighbours in the chat (#522).
            const queued = a.agent.autonomy === true && !a.agent.deletedAt;
            log.warn(
              { runId: x.runId, err, queued },
              "could not read the agent's work-without-asking setting; using the one it had when the run was queued",
            );
            settingNote = `Couldn't re-read this agent's Work without asking setting, so this message uses the setting it was queued with (${queued ? "on" : "off"}).`;
            return queued;
          },
        );
    // The plugin's approvals setting (design 4.4), read now like `billing`: "auto" asks the same gate.
    const wanted = agentSetting || (!x.summary && approvalsAskGate(x.harness));
    const gate = await decideRunAutonomy({
      config,
      // The launcher's proof, read at this decision: a `polvo verify` that failed shuts it at once.
      isolation: r.launcher.capabilities().isolation,
      agentSetting: wanted,
      harness: x.harness,
      engineUid: process.getuid?.() ?? null,
      req,
    });
    // Review N1: checked against the space's other runs and recorded in one synchronous call, with
    // no await between the check and the record, so two runs starting together cannot both pass.
    // Released in `finalize`, or by `askSession`, once the process has ended. N2: the run entered
    // the guard before its folders were made, so what earlier runs left is already swept or known
    // unswept. A computer run is an autonomous run here (G5): it is decided from this claim's
    // answer, never around it.
    // `ownSignIn`: its only credential is an own sign-in, which runs working without asking may read.
    const ownSignIn = x.harness.ownLoginAutonomy === true;
    const claimed = envGuard.claim(
      space.id,
      x.runId,
      { modelProxy: req.modelProxy, runAs: req.runAs, ownSignIn },
      gate,
    );
    if (!claimed.ok) {
      closeModel();
      return {
        req,
        closeNetwork: () => {},
        autonomy: gate,
        refused: refusedMessage(claimed.why, x.harness.name),
        computerReason: null,
        settingNote,
        credentialsSettled: () => Promise.resolve(),
      };
    }
    const autonomy = claimed.autonomy;
    if (autonomy.on) req.autonomy = true;

    let closeNetwork = closeModel;
    try {
      // The agent's computer (design 2): on top of the gate's yes, never in its place.
      const decided = decideComputer({
        computerOn: config.computerOn === true,
        isolation: config.isolation,
        profile: req.profile ?? "standard",
        summary: x.summary === true,
        autonomyOn: autonomy.on,
        selfTestPassed: config.computerOn === true && r.launcher.capabilities().computer.ok,
        origin: x.computerOrigin ?? null,
      });
      let computer = decided.computer;
      let computerReason = decided.reason;
      // Its network goes through the egress proxy; without one there is no computer.
      if (computer && !deps.egress) {
        computer = null;
        computerReason = "No computer for this run: the egress proxy is not running.";
      }
      let tools = mcp?.tools ?? [];
      let guides = untrusted ? [] : (x.guides ?? []);
      if (computer) {
        req.computer = computer;
        // Design 7: some app tools are not offered; git and gh do that work.
        tools = computerToolNames(computer, tools);
        if (mcp) req.mcp = { ...mcp, tools };
        if (x.onComputer) guides = await x.onComputer(computer);
        if (!x.sharedWorkdir) await c.ops.configureRemotes(x.runId, x.workdir, extras);
      }
      const network: "on" | "off" = computer ? "on" : folderNetwork;

      // Trusted hosts (#761) reach the owner's private machines: trusted working runs only, never
      // a run on outside content (untrusted profile) or a short ask (a summary).
      const trustedHosts = untrusted || x.summary ? [] : config.egressTrusted;
      let proxyUrl: string | undefined;
      if (deps.egress && config.isolation !== "none") {
        const egress = deps.egress;
        // A token of the grant's own (#485): the proxy URL is in the env of every process of the
        // run, so it must open the network and nothing else, never the run's polvo tools token
        // (`req.mcp.token`), which only the harness's MCP client holds.
        const token = randomBytes(32).toString("hex");
        egress.grant(
          token,
          egressPolicy({
            runId: x.runId,
            network,
            // Through the model proxy, a network-off run needs no model host: a key of the
            // agent's own then has no route out.
            modelHosts: modelProxy && network === "off" ? [] : x.harness.modelHosts,
            extraAllow: config.egressAllow,
            trusted: trustedHosts,
          }),
        );
        proxyUrl = egress.proxyUrl(token);
        closeNetwork = () => {
          egress.revoke(token);
          closeModel();
        };
      }

      // The broker's token (design 4.2): only with the `credential` grant, in a 0600 file of the
      // run user's in the run folder. The env names the file, never a GitHub token.
      let broker: { url: string; tokenFile: string } | null = null;
      if (computer?.credential && r.broker) {
        const lent = await c.ops.issueBrokerToken({
          a,
          runId: x.runId,
          runDir,
          workdir: x.workdir,
          extras,
          computer,
          threadId: a.session.threadId,
          ownBranches: ownBranchNames(x.workdir.session.branch),
        });
        if (lent) {
          broker = lent.env;
          const before = closeNetwork;
          closeNetwork = () => {
            lent.close();
            before();
          };
        }
      }

      // Granted keys (#394): through the credential proxy only, never for an untrusted run or a
      // short ask. Its variables are the run's own, never in `extraEnv`, which a helper takes over:
      // a helper gets the keys of its own (narrowed) grant, from its own call here. Network off
      // or on: the loopback proxy is the only way to the key's domains then (owner's decision).
      const creds =
        untrusted || x.summary || !x.credentials
          ? NO_CREDENTIAL_PROXY
          : await grantRunCredentials({
              ...x.credentials,
              proxy: r.modelProxy,
              credentials: deps.credentials,
              audit: r.audit,
              log: c.log,
              space,
              runId: x.runId,
              agentId: a.agent.id,
              redact: (text) => redactor.redact(text),
              reserved: [...(x.harness.reservedEnv ?? []), ...Object.keys(x.extraEnv ?? {})],
            });
      if (creds.url) req.credentialProxy = { url: creds.url };
      const closeBefore = closeNetwork;
      closeNetwork = () => {
        creds.revoke();
        closeBefore();
      };
      // A child started for a pull request (#530): the hook's variables, read fresh for this run.
      const prEnv = await runPrEnv(computer, deps, space, {
        threadId: a.session.threadId,
        folder: x.workdir.workspace,
        own: ownBranchNames(x.workdir.session.branch),
      });
      const extra = { ...x.extraEnv, ...creds.env, ...prEnv };

      req.network = network === "on";
      req.env = buildHarnessEnv({
        home,
        ...(tmpdir ? { tmpdir } : {}),
        ...(config.harnessPath ? { path: config.harnessPath } : {}),
        ...(config.harnessUser ? { user: config.harnessUser } : {}),
        ...(proxyUrl ? { proxyUrl } : {}),
        ...(computer
          ? { computer: { gitUser: await c.ops.gitUserOf(space, a.agent), broker } }
          : {}),
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
      });
      // Instructions: the same bytes on every run of the session (the system prompt, cached).
      // Context: what changes per run (the time, the memory index, a carried summary, the
      // record), with the prompt.
      const at = now();
      req.instructions =
        (untrusted
          ? untrustedInstructions({
              agent: a.agent,
              ownerName: rt.owner.name,
              mode: untrusted.mode,
              hiddenLine: strippedNotice(untrusted.stripped),
            })
          : null) ??
        [
          runInstructions({
            agent: a.agent,
            ownerName: rt.owner.name,
            session: a.session,
            workspace: x.workdir.workspace,
            workdir: x.workdir.path,
            extras: extras.map((e) => ({ name: e.workspace.name, path: e.path, branch: e.branch })),
            hasTools: mcp !== null,
            memoryDir,
            knowledgeDir,
            agentDir,
            tools,
            ...(computer ? { computer: true } : {}),
            // Only a run the egress proxy serves can reach them (#761).
            ...(proxyUrl ? { trustedHosts } : {}),
          }),
          ...guides,
        ].join("\n\n");
      req.context = untrusted
        ? nowLine({ now: at, timezone: space.timezone })
        : runContext({
            session: a.session,
            timezone: space.timezone,
            now: at,
            carrySummary: conversationId === null,
            record,
            ...(tail !== null ? { recordIsTail: true } : {}),
            ...indexes,
            // On the box grant, as the tools it says are not offered (`hiddenFromComputer`).
            ...(computer?.box ? { computer: true } : {}),
            // No checkout, no pull request to open (#650).
            ...(x.workdir.checkout ? { repository: true } : {}),
            proxiedKeys: creds.keys,
          });
      // Shell checks that read the command stay, unless this run is inside Sandcrab with a
      // read-only authority mount and is not a constrained run. One missing part leaves them on.
      if (
        trustedSandboxOf({
          sandcrab: config.sandcrab === true,
          autonomy: autonomy.on,
          untrusted: untrusted !== null,
          summary: x.summary === true,
          readOnly: req.permission !== "edit",
          extraCount: extras.length,
        })
      ) {
        req.authorityDir = await prepareAuthorityDir(config.dataDir, space.id, x.runId);
        req.trustedSandbox = true;
      }
      return {
        req,
        closeNetwork,
        autonomy,
        refused: null,
        computerReason,
        settingNote,
        credentialsSettled: () => creds.settled(),
      };
    } catch (err) {
      closeNetwork();
      throw err;
    }
  }

  return { extraEnvOf, guidesOf, removeUntrustedHome, runDirOps, buildRequest };
}
