// The Codex plugin: manifest, settings, health and the harness registration. The harness is the
// ACP base (`@polvo/acp`) with the Codex profile (profile.ts).
//
// What the host passes in `HostContext.env` (the composition root fills it; the plugin reads no
// process.env), the same names as the Claude plugin:
//   POLVO_ISOLATION   "none" in development: runs are the current user, signed in with their own
//                     `codex login` (`~/.codex/auth.json`, linked into each run, never copied)
//   HOME, USER        that user's home and name; read only when POLVO_ISOLATION is "none"
//   POLVO_BUILD_PATH  directories of node, npm/pnpm and git (PATH syntax): put first on each run's
//                     PATH, and where `node` for the adapter is found
//   PATH              where else to find `node`; never given to runs
//   POLVO_CODEX_BIN   the pinned adapter's entry (`.../@agentclientprotocol/codex-acp/dist/index.js`),
//                     overridden by the plugin setting
import { accessSync, constants } from "node:fs";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import {
  approvalsFromSettings,
  approvalsSettingsField,
  createAcpHarness,
  type AcpAuth,
  type AcpAuthLender,
  type AcpHarness,
} from "@polvo/acp";
import {
  definePlugin,
  Redact,
  RunPermissions,
  type Plugin,
  type PluginFacts,
  type RunRequest,
  type SpaceContext,
} from "@polvo/kernel";
import { billingFromSettings, billingSettingsFields, buildHarnessEnv } from "@polvo/kernel/harness";

import { CODEX_LOGIN_STORE } from "./login.js";
import { CODEX_MODELS } from "./models.js";
import { CODEX_ADAPTER_BIN, CODEX_HARNESS_ID, CODEX_MODEL_HOSTS, codexProfile, NODE_BIN } from "./profile.js";

export const CODEX_PLUGIN_ID = "codex";
/** The secret field an OpenAI API key is stored in. */
export const CODEX_API_KEY_SLOT = "apiKey";

/**
 * Said wherever the plugin speaks about cancel: Codex runs each shell command in a session of its
 * own, so the kill of the adapter's process group does not reach it (spike 3, C6). With a run user
 * the engine stops every process of that user once the space's last run has ended; without one
 * (development) nothing does.
 */
export const CANCEL_WITHOUT_RUN_USER =
  "In development (no run user) a stopped Codex run can leave a shell command it started running until it ends by itself.";
/** The same with a run user (review L4): said on the health line in production too. */
export const CANCEL_WITH_RUN_USER =
  "A stopped Codex run can leave a shell command it started running until the space's last run ends; in a busy space that can be a long time.";

/**
 * Health, while the last run on the space's stored ChatGPT sign-in found Codex refusing it and no
 * sign-in has replaced the file since (#389): expired, revoked, or its refresh token used up.
 */
export const SIGN_IN_REFUSED_HEALTH =
  "Codex could not use this space's ChatGPT sign-in on its last run: it has expired, was refused, or the run could not read it (the run's card says which). Sign in again with ChatGPT on this page.";

/** `ctx.data` key: the stored sign-in file Codex refused, as it was then. */
const REFUSED_KEY = "refusedSignIn";

interface RefusedSignIn {
  file: string;
  /** Inode and change time: a new sign-in renames a new file over it, a refresh too. */
  id: string;
  at: string;
}

/** The stored file's identity, or null when there is none (never signed in, or signed out). */
async function fileId(file: string): Promise<string | null> {
  try {
    const st = await lstat(file, { bigint: true });
    return st.isFile() ? `${st.ino}:${st.ctimeNs}` : null;
  } catch {
    // ignore: no file here means no stored sign-in to remember
    return null;
  }
}

/** The refusal `ctx.data` holds, while it is still about the file stored now; else null. */
async function refusedNow(ctx: SpaceContext): Promise<RefusedSignIn | null> {
  const r = ctx.data.get(REFUSED_KEY) as RefusedSignIn | undefined;
  if (!r || typeof r.file !== "string") return null;
  return (await fileId(r.file)) === r.id ? r : null;
}

/** What the plugins page says about Codex, also while it is off. */
export const CODEX_FACTS: PluginFacts = {
  abilities: [
    "Think, write and answer using the models of your OpenAI account.",
    "Read the files in the folders you give them, and change them or run commands once you approve (or, with approvals set to automatic, once polvo does).",
    "Use the skills and tools you give them.",
    "Read AGENTS.md from the folder. polvo removes a `.codex` folder from it before each run: it can start programs.",
  ],
  needs: [
    "The Codex ACP adapter installed from this page.",
    "A ChatGPT sign-in from this page, or an OpenAI API key pasted below. In development, your own `codex login` on this computer.",
  ],
  contributes: () => ({
    harnesses: [
      {
        id: CODEX_HARNESS_ID,
        name: "Codex",
        models: CODEX_MODELS.map((m) => ({ id: m.id, name: m.name })),
        reportsCost: false,
      },
    ],
    channels: [],
    tools: [],
    automationNodes: [],
    bundles: [],
  }),
};

interface HostSettings {
  /** POLVO_ISOLATION=none: no run user, so no OS boundary around runs. */
  development: boolean;
  devLogin: { home: string; user: string } | null;
  buildPath: string[];
  searchPath: string | undefined;
  /** The adapter's entry from the host; null: not installed. */
  adapterBin: string | null;
}

const splitList = (v: string | undefined, sep: string): string[] =>
  (v ?? "")
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);

export function hostSettings(env: Readonly<Record<string, string | undefined>>): HostSettings {
  const dev = env.POLVO_ISOLATION === "none";
  return {
    development: dev,
    devLogin: dev && env.HOME && env.USER ? { home: env.HOME, user: env.USER } : null,
    buildPath: [...new Set(splitList(env.POLVO_BUILD_PATH, delimiter))],
    searchPath: env.PATH,
    adapterBin: env.POLVO_CODEX_BIN || null,
  };
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    // ignore: the answer is "not executable here"
    return false;
  }
}

/** The first executable `name` on `paths`, else `name` itself (the base then refuses the run). */
function findOnPath(name: string, paths: (string | undefined)[]): string {
  for (const dir of paths.flatMap((p) => (p ? p.split(delimiter) : []))) {
    const candidate = join(dir, name);
    if (dir && isExecutable(candidate)) return candidate;
  }
  return name;
}

/**
 * The pinned artifacts, from the host and the plugin setting only (never a run's PATH): the
 * adapter's entry and the first `node` on the build path. A missing one refuses the run.
 */
export function codexBins(config: Readonly<Record<string, unknown>>, host: HostSettings): Record<string, string> {
  const setting = typeof config.binaryPath === "string" && config.binaryPath ? config.binaryPath : null;
  return {
    [CODEX_ADAPTER_BIN]: setting ?? host.adapterBin ?? "codex-acp",
    [NODE_BIN]: findOnPath("node", [host.buildPath.join(delimiter), host.searchPath]),
  };
}

/**
 * API key first; then the developer's own login; else the space's ChatGPT login that polvo's
 * sign-in stored (`space`; a run without one reports not signed in).
 * The key is lent: `fn` runs inside `ctx.secrets.use`, so the store's leak guard checks what `fn`
 * returns, and the key is never handed back out of the callback.
 */
function authLender(ctx: SpaceContext, host: HostSettings): AcpAuthLender {
  return async (fn) => {
    const fallback = () => fn(host.devLogin ? { kind: "login", ...host.devLogin } : { kind: "space" });
    if (!(await ctx.secrets.has(CODEX_API_KEY_SLOT))) return fallback();
    return ctx.secrets.use(CODEX_API_KEY_SLOT, (s) => {
      const value = "value" in s ? s.value : "password" in s ? s.password : "";
      return value ? fn({ kind: "secret", value }) : fallback();
    });
  };
}

/** A probe env like a run's: built from nothing, HOME a throwaway directory. */
async function withProbeEnv<T>(fn: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "polvo-codex-probe-"));
  try {
    return await fn(buildHarnessEnv({ home, tmpdir: home }));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/** What `approvals` means for Codex (design §4.4). */
const APPROVALS_HELP =
  "Codex asks before every file change and every command (its own sandbox cannot run under polvo). Ask: you approve each one. Auto: every agent on Codex works without asking, as if its own \"Work without asking\" switch were on, whenever polvo's checks for that pass, and it can then read and copy this space's ChatGPT sign-in or the API key saved here; polvo notes each approval on the run. A run that does not pass, a read-only run, and anything touching `.codex` still ask or are refused.";

export function createCodexPlugin(): Plugin {
  let host: HostSettings = hostSettings({});
  // The last write of each space's sign-in record, so a health check reads it once it is stored.
  const recording = new Map<string, Promise<void>>();

  /**
   * A run on the space's stored sign-in tells whether Codex took it (`onSignIn`): a refusal is
   * kept against the file as it is now, an accepted run clears it. Other sign-ins are not kept.
   */
  const signInSeen = (ctx: SpaceContext) => (o: { req: RunRequest; auth: AcpAuth["kind"]; accepted: boolean }): void => {
    const stateDir = o.req.stateDir;
    if (o.auth !== "space" || !stateDir) return;
    const write = async () => {
      if (o.accepted) {
        if (ctx.data.get(REFUSED_KEY) !== undefined) await ctx.data.set(REFUSED_KEY, undefined);
        return;
      }
      const file = join(stateDir, CODEX_LOGIN_STORE);
      const id = await fileId(file);
      const record: RefusedSignIn | undefined = id ? { file, id, at: new Date().toISOString() } : undefined;
      await ctx.data.set(REFUSED_KEY, record);
    };
    const before = recording.get(ctx.space.id) ?? Promise.resolve();
    recording.set(
      ctx.space.id,
      before.then(write).catch((err: unknown) => ctx.log.warn({ err, runId: o.req.runId }, "the codex sign-in record was not kept")),
    );
  };
  // One harness per space while the plugin is on, so what enable and health learn about the
  // sign-in (an API key forces metered billing) is what the registered harness bills by.
  const live = new Map<string, AcpHarness>();

  const harnessFor = (ctx: SpaceContext): AcpHarness =>
    createAcpHarness(codexProfile({ buildPath: host.buildPath }), {
      bins: codexBins(ctx.config, host),
      auth: authLender(ctx, host),
      approvals: approvalsFromSettings(ctx.config),
      // No setting: the agent's "Work without asking" switch is the one consent (the editor warns
      // beside it). The harness still reports it only on the space's own sign-in or a stored key.
      ownLoginAutonomy: true,
      billing: billingFromSettings(ctx.config),
      permissions: ctx.services.maybe(RunPermissions),
      redact: ctx.services.maybe(Redact),
      space: ctx.space,
      log: ctx.log,
      onSignIn: signInSeen(ctx),
    });

  return definePlugin({
    manifest: {
      id: CODEX_PLUGIN_ID,
      name: "Codex",
      version: "1.0.0",
      apiVersion: 1,
      icon: "terminal-window",
      // `run-permissions`: every request Codex makes is answered through it (design §4.1).
      // `redact`: a failed call's cause is redacted before the run's card shows it.
      uses: { services: [RunPermissions.id, Redact.id], secrets: [CODEX_API_KEY_SLOT], hosts: CODEX_MODEL_HOSTS },
      summary: "Runs agents on Codex, OpenAI's coding agent, through its ACP adapter.",
      description:
        "Agents chat, read files, and change files or run commands through the pinned Codex ACP adapter on this machine. Codex runs read-only: every change and every command is a request polvo answers, by asking you or, with approvals set to automatic, by itself. polvo hands each run its instructions and the app's tools and reads back text, tool calls and context use. Codex reports no cost, so polvo estimates it. A `.codex` folder in the agent's folders is removed before each run.",
      provides: ["harness", "ui"],
      // Off until the owner switches it on: checked against the real adapter only in a spike.
      defaultEnabled: false,
      settings: {
        fields: [
          {
            key: "binaryPath",
            kind: "text",
            label: "Codex ACP adapter",
            help: "Path to the adapter's `dist/index.js`. Empty: the one installed from this page.",
            advanced: true,
          },
          {
            key: CODEX_API_KEY_SLOT,
            kind: "secret",
            label: "OpenAI API key",
            help: "Create one at platform.openai.com. Billed per use. When set it is used instead of a ChatGPT sign-in. In development your own `codex login` on this computer is used when this is empty.",
            credentialType: "api_key",
          },
          approvalsSettingsField(APPROVALS_HELP),
          ...billingSettingsFields(
            "Pay per use: polvo's estimate counts against your budgets and a run stops at its budget. Subscription: your ChatGPT plan pays (only with a ChatGPT sign-in: from this page, or your own `codex login` in development), so runs count $0 here and stop at the turn and time limits below. An API key is always pay per use.",
          ),
        ],
      },
    },
    facts: CODEX_FACTS,
    load(h) {
      host = hostSettings(h.env);
    },
    async enable(ctx) {
      const harness = harnessFor(ctx);
      // The engine reads billing when a run starts, before the run lends the sign-in: read it
      // now, or the first run after a restart is billed per use and stopped by the budget.
      await harness.readSignIn();
      live.set(ctx.space.id, harness);
      ctx.onDispose(() => {
        if (live.get(ctx.space.id) === harness) live.delete(ctx.space.id);
      });
      ctx.register.harness(harness);
    },
    async health(ctx) {
      const harness = live.get(ctx.space.id) ?? harnessFor(ctx);
      await harness.readSignIn();
      const health = await withProbeEnv((env) => harness.probe({ env }));
      const cancel = host.development ? CANCEL_WITHOUT_RUN_USER : CANCEL_WITH_RUN_USER;
      // The probe cannot open the space's stored sign-in (it has no run user and no state folder):
      // what the last run found is what tells a refused sign-in from a good one (#389).
      await recording.get(ctx.space.id);
      const kind = await authLender(ctx, host)((a) => Promise.resolve(a.kind));
      const refused = kind === "space" ? await refusedNow(ctx) : null;
      if (refused)
        return {
          status: "unavailable",
          message: [SIGN_IN_REFUSED_HEALTH, health.status === "ok" ? null : health.message, cancel].filter(Boolean).join(" "),
          ...(health.version ? { detail: { version: health.version } } : {}),
        };
      return {
        status: health.status,
        message: `${health.message} ${cancel}`,
        ...(health.version ? { detail: { version: health.version } } : {}),
      };
    },
  });
}

/** The plugin object `apps/api` hands the kernel. */
export const codexPlugin = createCodexPlugin();
