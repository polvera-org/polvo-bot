import { modelIdsFromSetting, providerSettingsKeys } from "@polvo/base";
import {
  pluginPatchInput,
  type AgentProgramOption,
  type HarnessDto,
  type HarnessInstallDto,
  type HarnessSignInDto,
  type ModelCatalog,
  harnessSignInCancelInput,
  harnessSignInCodeInput,
  type PluginActionResult,
  type PluginDto,
  type PluginHealth,
  type PluginManifest,
} from "@polvo/shared";

import {
  CRABAGENT_MODEL_IDS,
  defaultRuntime,
  pluginManifests,
  SCENARIOS,
  type PluginRuntimeRow,
  type PluginScenario,
} from "../fixtures/plugins";
import { connectionFor, isGithubScenario } from "../fixtures/github";
import { HttpError, conflict, invalid, notFound, parse, route, type MockContext } from "../http";
import { T, type AgentRow, type AutomationRow, type PluginStateRow } from "../types";
import { installEntry } from "./market";
import { inSpace } from "./util";

/** Ids of plugins enabled in the active space. */
export function enabledPlugins(ctx: MockContext): Set<string> {
  return new Set(
    inSpace<PluginStateRow>(ctx, T.pluginStates)
      .filter((s) => s.enabled)
      .map((s) => s.pluginId),
  );
}

/** Mock-only table: pretend machine state and which secrets are saved. Values are never kept. */
const RUNTIME = "pluginRuntime";

/** The Cursor CLI version the mock plays: health and Check continue name the same one. */
const CURSOR_MOCK_VERSION = "2025.11.06";

function manifestOf(id: string): PluginManifest {
  const m = pluginManifests.find((x) => x.id === id);
  if (!m) throw notFound("Plugin");
  return m;
}

function runtimeOf(ctx: MockContext, id: string): PluginRuntimeRow {
  const table = ctx.db.table<PluginRuntimeRow>(RUNTIME);
  const key = `${ctx.space()}:${id}`;
  const found = table.get(key);
  if (found) return found;
  return table.insert(defaultRuntime(ctx.space(), id));
}

/**
 * Sets what the pretend machine is like for one program in one space: first-run setup uses it so
 * the Connect step after it shows what the review switch asked for (`?fresh=1&machine=…`).
 */
export function pretendProgram(ctx: MockContext, pluginId: string, scenario: PluginScenario): void {
  const rt = runtimeOf(ctx, pluginId);
  ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, { scenario, checkedAt: ctx.now() });
}

/**
 * The mock plays the workspace container, which installs the harness CLIs itself: the pinned
 * version, a pretend download that takes `INSTALL_MS`, then "installed, not signed in" (or a
 * failure, in the "install_fails" demo state).
 */
const PINNED: Record<string, { name: string; version: string; bytes: number; host: string }> = {
  claude: {
    name: "Claude Code",
    version: "2.1.332",
    bytes: 402_325_736,
    host: "downloads.claude.ai",
  },
  cursor: {
    name: "Cursor CLI",
    version: CURSOR_MOCK_VERSION,
    bytes: 175_500_000,
    host: "downloads.cursor.com",
  },
  codex: {
    name: "Codex ACP adapter",
    version: "2.12.0",
    bytes: 96_000_000,
    host: "registry.npmjs.org",
  },
  antigravity: {
    name: "Antigravity CLI",
    version: "1.5.17",
    bytes: 278_000_000,
    host: "storage.googleapis.com",
  },
  crabagent: {
    name: "crabagent",
    version: "0.5.0",
    bytes: 6_085_559,
    host: "github.com",
  },
  pi: {
    name: "pi coding agent",
    version: "1.8.0",
    bytes: 175_000_000,
    host: "registry.npmjs.org",
  },
};
export const INSTALL_MS = 2000;

function installDto(ctx: MockContext, id: string): HarnessInstallDto {
  const pin = PINNED[id];
  if (!pin) throw notFound("A CLI to install for that plugin");
  const rt = runtimeOf(ctx, id);
  // Installed by the owner (a development machine): this server installs nothing itself.
  if (rt.scenario === "by_hand")
    return {
      pluginId: id,
      name: pin.name,
      managed: false,
      pinned: pin.version,
      installed: null,
      state: "idle",
      phase: null,
      receivedBytes: 0,
      totalBytes: null,
      error: null,
    };
  const base = {
    pluginId: id,
    name: pin.name,
    managed: true,
    pinned: pin.version,
    phase: null,
    receivedBytes: 0,
    totalBytes: null,
  };
  const missing = rt.scenario === "not_installed" || rt.scenario === "install_fails";
  if (rt.installStartedAt) {
    const elapsed = Date.parse(ctx.now()) - Date.parse(rt.installStartedAt);
    if (elapsed < INSTALL_MS) {
      const share = Math.max(0, elapsed) / INSTALL_MS;
      return {
        ...base,
        installed: missing ? null : pin.version,
        state: "installing",
        phase: share < 0.8 ? "download" : "verify",
        receivedBytes: Math.round(pin.bytes * Math.min(1, share / 0.8)),
        totalBytes: pin.bytes,
        error: null,
      };
    }
    const failed = rt.scenario === "install_fails";
    ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, {
      installStartedAt: undefined,
      ...(failed
        ? {
            installError: `Could not reach ${pin.host}. Check that this server can reach the internet, then try again.`,
          }
        : { scenario: "not_signed_in", checkedAt: ctx.now() }),
    });
    return installDto(ctx, id);
  }
  return {
    ...base,
    installed: missing ? null : pin.version,
    state: rt.installError ? "failed" : "idle",
    error: rt.installError ?? null,
  };
}

/**
 * The mock plays "Log in with your Claude account" in the workspace container: the link after
 * `SIGN_IN_LINK_MS`, then the code. A code `<8 or more characters>#<MOCK_SIGN_IN_STATE>` is
 * accepted, one starting with "refused" is turned down the way Claude does, any other shape is a
 * 400 on the field. The token is never kept: only that the slot holds one.
 *
 * Codex and Antigravity keep a login file instead of a token (`slot: null`). Codex shows a link
 * and a one-time code and takes nothing back: the mock plays the owner finishing on OpenAI's page
 * `SIGN_IN_DEVICE_MS` after the code shows. Antigravity takes a pasted code or the whole address
 * Google sent the owner to (anything ending in `MOCK_SIGN_IN_STATE`; "refused…" is turned down).
 */
export const SIGN_IN_LINK_MS = 400;
export const SIGN_IN_CHECK_MS = 600;
export const SIGN_IN_DEVICE_MS = 3000;
export const MOCK_SIGN_IN_STATE = "mockStateMockStateMockState00";
export const MOCK_SIGN_IN_URL = `https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=mockChallengeMockChallengeMockChallenge00&code_challenge_method=S256&state=${MOCK_SIGN_IN_STATE}`;
export const MOCK_CODEX_SIGN_IN_URL = "https://auth.openai.com/codex/device";
export const MOCK_CODEX_SIGN_IN_CODE = "QK7D-M4XWP";
export const MOCK_ANTIGRAVITY_SIGN_IN_URL = `https://accounts.google.com/o/oauth2/v2/auth?client_id=mock.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&code_challenge=mockChallengeMockChallengeMockChallenge00&code_challenge_method=S256&state=${MOCK_SIGN_IN_STATE}`;
const WHOLE_CODE = "Paste the whole code from the Claude page: two parts joined by #.";

interface MockSignIn {
  /** The secret field a token lands in; null: a login file is kept instead. */
  slot: string | null;
  /** The CLI as the sign-in names it. */
  name: string;
  account: string;
  url: string;
  /** A one-time code typed on the vendor's page. */
  code: string | null;
  /** Whether a code is pasted back. */
  paste: boolean;
}
const SIGN_IN: Record<string, MockSignIn> = {
  claude: {
    slot: "token",
    name: "Claude Code",
    account: "Claude",
    url: MOCK_SIGN_IN_URL,
    code: null,
    paste: true,
  },
  codex: {
    slot: null,
    name: "Codex",
    account: "ChatGPT",
    url: MOCK_CODEX_SIGN_IN_URL,
    code: MOCK_CODEX_SIGN_IN_CODE,
    paste: false,
  },
  antigravity: {
    slot: null,
    name: "Antigravity",
    account: "Google",
    url: MOCK_ANTIGRAVITY_SIGN_IN_URL,
    code: null,
    paste: true,
  },
};

function signInDto(ctx: MockContext, id: string): HarnessSignInDto {
  const kind = SIGN_IN[id];
  if (!kind || !PINNED[id]) throw notFound("A sign-in for that plugin");
  const { slot } = kind;
  let rt = runtimeOf(ctx, id);
  // As the real API outside the workspace container: no sign-in from the page at all (404).
  if (rt.scenario === "by_hand") throw notFound("A sign-in for that plugin");
  let s = rt.signIn;
  const since = s ? Date.parse(ctx.now()) - Date.parse(s.at) : 0;
  const move = (next: Partial<NonNullable<PluginRuntimeRow["signIn"]>>, extra = {}) => {
    s = { ...s!, ...next, at: ctx.now() };
    rt = ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, { signIn: s, ...extra }) ?? rt;
  };
  /** Where a finished sign-in lands: the token's field, or the kept login file. */
  const landed = () =>
    slot
      ? { secretsSet: [...new Set([...rt.secretsSet, slot])], checkedAt: ctx.now() }
      : { loginKept: true, checkedAt: ctx.now() };
  if (s?.state === "starting" && since >= SIGN_IN_LINK_MS) move({ state: "waiting" });
  else if (s?.state === "waiting" && Date.parse(ctx.now()) > Date.parse(s.expiresAt))
    move({ state: "expired" });
  // A one-time code: the owner finishes on the vendor's page, and the sign-in ends by itself.
  else if (s?.state === "waiting" && !kind.paste && since >= SIGN_IN_DEVICE_MS)
    move({ state: "signed_in" }, landed());
  else if (s?.state === "checking" && since >= SIGN_IN_CHECK_MS)
    move(
      s.accepted
        ? { state: "signed_in" }
        : {
            state: "failed",
            error: `${kind.account} did not accept that code. It may be incomplete, used already, or from an earlier try. Start again to get a new link.`,
          },
      s.accepted ? landed() : {},
    );
  const missing = rt.scenario === "not_installed" || rt.scenario === "install_fails";
  const waiting = s?.state === "waiting";
  return {
    pluginId: id,
    name: kind.name,
    available: true,
    reason: null,
    installed: !missing,
    slot,
    signedIn: slot ? null : rt.loginKept === true,
    session: s
      ? {
          id: s.id,
          state: s.state,
          url: waiting ? kind.url : null,
          code: waiting ? kind.code : null,
          paste: kind.paste,
          expiresAt: s.expiresAt,
          error: s.error,
        }
      : null,
  };
}

function stateOf(ctx: MockContext, id: string) {
  const row = ctx.db.table<PluginStateRow>(T.pluginStates).get(`${ctx.space()}:${id}`);
  return row
    ? { pluginId: id, enabled: row.enabled, enabledAt: row.enabledAt, config: row.config }
    : { pluginId: id, enabled: false, enabledAt: null, config: {} as Record<string, unknown> };
}

/** The saved settings with the manifest's defaults filled in. */
function effectiveConfig(m: PluginManifest, config: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of m.settings.fields)
    if ("default" in f && f.default !== undefined) out[f.key] = f.default;
  return { ...out, ...config };
}

const list = (words: string[]) =>
  words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1] ?? ""}`;

type Check = PluginHealth["checks"][number];
const check = (id: string, label: string, state: Check["state"], note?: string): Check => ({
  id,
  label,
  state,
  ...(note ? { note } : {}),
});

/** Claude Code and Cursor: installed, version, signed in. */
function programHealth(
  rt: PluginRuntimeRow,
  cfg: Record<string, unknown>,
  p: {
    name: string;
    bin: string;
    version: string;
    tokenKey: string;
    loginCommand: string;
    where: string;
    /** Codex, Antigravity: signed in from the page (a kept login file) or with a pasted key only. */
    fromPage?: { account: string };
  },
): Omit<PluginHealth, "checkedAt"> {
  const configured = typeof cfg.binaryPath === "string" && cfg.binaryPath ? cfg.binaryPath : p.bin;
  const found =
    rt.scenario !== "not_installed" &&
    rt.scenario !== "install_fails" &&
    (configured === p.bin || configured.endsWith(`/${p.bin}`));
  if (!found) {
    return {
      status: "unavailable",
      message:
        configured === p.bin
          ? `${p.name} is not installed on this machine.`
          : `${p.name} is not at ${configured}.`,
      fix: `Install ${p.name} (${p.where}), then check again. If it is installed somewhere unusual, put its path under Advanced.`,
      checks: [
        check("installed", "Installed", "problem", "Not found"),
        check("version", "Version", "unknown"),
        check("signed-in", "Signed in", "unknown"),
      ],
    };
  }
  const withToken = rt.secretsSet.includes(p.tokenKey);
  const signedIn =
    withToken ||
    (p.fromPage
      ? rt.loginKept === true
      : rt.scenario !== "not_signed_in" && rt.scenario !== "by_hand");
  if (!signedIn) {
    return {
      status: "unavailable",
      message: `${p.name} is installed but not signed in.`,
      fix: p.fromPage
        ? `Log in with your ${p.fromPage.account} account below, then check again. Or paste an API key.`
        : `Run \`${p.loginCommand}\` once in a terminal and sign in, then check again. Or paste a token below.`,
      detail: { version: p.version },
      checks: [
        check("installed", "Installed", "ok", `At ${configured}`),
        check("version", "Version", "ok", p.version),
        check("signed-in", "Signed in", "problem", "Not signed in"),
      ],
    };
  }
  return {
    status: "ok",
    message: `Working. ${p.name} ${p.version} is installed and signed in.`,
    detail: { version: p.version },
    checks: [
      check("installed", "Installed", "ok", `At ${configured}`),
      check("version", "Version", "ok", p.version),
      check(
        "signed-in",
        "Signed in",
        "ok",
        withToken
          ? p.fromPage
            ? "With the API key you saved"
            : "With the token you saved"
          : p.fromPage
            ? `With your ${p.fromPage.account} account`
            : "With this computer's login",
      ),
    ],
  };
}

/** The mock's model lists, by provider: a few entries in each provider's own form. */
const MODEL_CATALOGS: Record<string, ModelCatalog["items"]> = {
  openrouter: [
    {
      id: "openai/gpt-5.4-nano",
      name: "OpenAI GPT-5.4 nano",
      price: { inputMicrousdPerMTok: 200_000, outputMicrousdPerMTok: 1_250_000 },
    },
    {
      id: "qwen/qwen3-coder",
      name: "Qwen3 Coder",
      price: { inputMicrousdPerMTok: 220_000, outputMicrousdPerMTok: 950_000 },
    },
  ],
  "opencode-go": [
    {
      id: "kimi-k3.1-pro",
      name: "Kimi K3.1 Pro",
      price: {
        inputMicrousdPerMTok: 2_000_000,
        outputMicrousdPerMTok: 10_000_000,
        cacheReadMicrousdPerMTok: 200_000,
        cacheWriteMicrousdPerMTok: 2_000_000,
      },
    },
    {
      id: "glm-5.4",
      name: "GLM-5.4",
      price: {
        inputMicrousdPerMTok: 200_000,
        outputMicrousdPerMTok: 1_200_000,
        cacheReadMicrousdPerMTok: 20_000,
        cacheWriteMicrousdPerMTok: 250_000,
      },
    },
  ],
  opencode: [
    {
      id: "kimi-k3",
      name: "Kimi K3",
      price: {
        inputMicrousdPerMTok: 3_000_000,
        outputMicrousdPerMTok: 15_000_000,
        cacheReadMicrousdPerMTok: 300_000,
        cacheWriteMicrousdPerMTok: 3_000_000,
      },
    },
  ],
  subq: [{ id: "subq-savant-1.4", name: "SubQ Savant 1.4" }],
  openai: [{ id: "gpt-6.2-sol", name: "gpt-6.2-sol" }],
};

/** crabagent's own default base URL of each provider polvo's model proxy routes (profile.ts `CRABAGENT_UPSTREAMS`). */
const CRABAGENT_ROUTED_BASE_URLS: Record<string, string> = {
  anthropic: "https://api.anthropic.com",
  openrouter: "https://openrouter.ai/api/v1",
  opencode: "https://opencode.ai/inference/openai/v1",
  "opencode-go": "https://opencode.ai/inference/go/openai/v1",
  subq: "https://api.subq.ai/v1",
  openai: "https://api.openai.com/v1",
};

/** As the plugin's `profileOptions` then `crabagentRouteOf`: a preset at crabagent's default base URL (or none). */
function crabagentRouted(cfg: Record<string, unknown>): boolean {
  // A provider the plugin does not know is its default, OpenRouter; openai-compatible is never routed.
  if (cfg.provider === "openai-compatible") return false;
  const provider =
    typeof cfg.provider === "string" && Object.hasOwn(CRABAGENT_ROUTED_BASE_URLS, cfg.provider)
      ? cfg.provider
      : "openrouter";
  const preset = CRABAGENT_ROUTED_BASE_URLS[provider];
  if (!preset) return false;
  if (provider === "anthropic") return true;
  const base =
    provider === "subq" ? undefined : (cfg[providerSettingsKeys(provider).baseUrl] ?? cfg.baseUrl);
  const raw = typeof base === "string" ? base.trim() : "";
  let baseUrl = "";
  try {
    const u = raw ? new URL(raw) : null;
    if (u && (u.protocol === "https:" || u.protocol === "http:") && u.hostname) baseUrl = raw;
  } catch {
    // Not an address: the plugin drops it, as if unset.
  }
  const trim = (u: string) => u.replace(/\/+$/, "");
  return !baseUrl || trim(baseUrl) === trim(preset);
}

/** As the real plugin's health: a backend it does not know, no run. Unset, polvo's isolation.
 * With polvo's isolation, a provider the model proxy cannot reach (`UNROUTABLE_PROVIDER`).
 * Then its probe: no API key, no sign-in (`NOT_SIGNED_IN`); with one, "<version>, signed in."
 * Either way the backend's note follows. The message and fix are split as the API's `splitFix` does,
 * and the checks are the API's own two for a harness (plugins.routes.ts `checksOf`). */
function crabagentHealth(
  cfg: Record<string, unknown>,
  rt: PluginRuntimeRow,
): Omit<PluginHealth, "checkedAt"> {
  const backend =
    cfg.backend === undefined || cfg.backend === null || cfg.backend === "" ? "polvo" : cfg.backend;
  if (backend !== "polvo" && backend !== "docker" && backend !== "libkrun")
    return {
      status: "unavailable",
      message:
        "crabagent's Sandcrab backend is not one it knows. Choose one under Advanced on the crabagent plugin page.",
      checks: [
        check("installed", "Installed on this machine", "unknown"),
        check("signed-in", "Signed in", "problem"),
      ],
    };
  if (backend === "polvo" && !crabagentRouted(cfg))
    return {
      status: "unavailable",
      message:
        "crabagent's tools run in its own process here, so it may not hold a provider key, and polvo's model proxy cannot reach this provider or base URL. Choose OpenRouter, OpenAI, OpenCode, SubQ or Anthropic, with no base URL, on the crabagent plugin page.",
      checks: [
        check("installed", "Installed on this machine", "unknown"),
        check("signed-in", "Signed in", "problem"),
      ],
    };
  const note =
    backend === "docker"
      ? "Docker backend: the run user needs the Docker socket, which is as good as root on this computer. Use it only on a computer one person owns."
      : backend === "libkrun"
        ? "libkrun backend: each sandbox is a microVM of the run user's own, with no daemon."
        : "polvo's isolation: crabagent's tools run in its own process, as the space's run user or in the run's Sandcrab sandbox, like any other agent's.";
  const version = PINNED.crabagent?.version ?? "";
  // As the ACP base's probe: the pinned binary missing comes before the key.
  if (rt.scenario === "not_installed" || rt.scenario === "install_fails")
    return {
      status: "unavailable",
      message: `The pinned crabagent (/opt/polvo-harness/crabagent/current/crab) is missing. Install it on the plugin page. ${note}`,
      checks: [
        check("installed", "Installed on this machine", "problem", "Not found"),
        check("signed-in", "Signed in", "unknown"),
      ],
    };
  const installed = check("installed", "Installed on this machine", "ok", `Version ${version}`);
  const provider = typeof cfg.provider === "string" ? cfg.provider : "openrouter";
  const legacyProvider = cfg.apiKeyProvider ?? provider;
  if (
    !rt.secretsSet.includes(providerSettingsKeys(provider).apiKey) &&
    !(provider === legacyProvider && rt.secretsSet.includes("apiKey"))
  )
    return {
      status: "unavailable",
      message: "crabagent has no API key.",
      fix: `Paste the key of the chosen provider on the crabagent plugin page. ${note}`,
      detail: { version },
      checks: [installed, check("signed-in", "Signed in", "problem")],
    };
  return {
    status: "ok",
    message: `crabagent ${version}, signed in. ${note}`,
    detail: { version },
    checks: [installed, check("signed-in", "Signed in", "ok")],
  };
}

const PI_PROVIDER_NAMES: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
};

/** As the pi plugin's probe: installed, a provider chosen, its API key saved. No sign-in. */
function piHealth(
  cfg: Record<string, unknown>,
  rt: PluginRuntimeRow,
): Omit<PluginHealth, "checkedAt"> {
  const version = PINNED.pi?.version ?? "";
  const configured = typeof cfg.binaryPath === "string" && cfg.binaryPath ? cfg.binaryPath : null;
  const missing = rt.scenario === "not_installed" || rt.scenario === "install_fails";
  if (missing || (configured && !configured.endsWith("/dist/bundle/cli.js")))
    return {
      status: "unavailable",
      message: `pi is not installed (${configured ?? "pi (not installed)"} is missing). Install it from the pi plugin page.`,
      checks: [
        check("installed", "Installed", "problem", "Not found"),
        check("version", "Version", "unknown"),
        check("key", "API key", "unknown"),
      ],
    };
  const installed = [
    check("installed", "Installed", "ok", configured ? `At ${configured}` : "From this page"),
    check("version", "Version", "ok", version),
  ];
  const name = PI_PROVIDER_NAMES[typeof cfg.provider === "string" ? cfg.provider : "anthropic"];
  if (!name)
    return {
      status: "unavailable",
      message: "Choose a model provider on the pi plugin page.",
      detail: { version },
      checks: [...installed, check("key", "API key", "unknown")],
    };
  if (!rt.secretsSet.includes("apiKey"))
    return {
      status: "unavailable",
      message: `Paste your ${name} API key on the pi plugin page.`,
      detail: { version },
      checks: [...installed, check("key", "API key", "problem", "Not saved")],
    };
  return {
    status: "ok",
    message: `pi ${version} is ready with your ${name} key.`,
    detail: { version },
    checks: [...installed, check("key", "API key", "ok", `Your ${name} key`)],
  };
}

function healthOf(
  m: PluginManifest,
  cfg: Record<string, unknown>,
  rt: PluginRuntimeRow,
): Omit<PluginHealth, "checkedAt"> {
  if (m.id === "claude")
    return programHealth(rt, cfg, {
      name: "Claude Code",
      bin: "claude",
      version: "2.1.332",
      tokenKey: "token",
      loginCommand: "claude",
      where: "claude.com/claude-code",
    });
  if (m.id === "cursor")
    return programHealth(rt, cfg, {
      name: "Cursor",
      bin: "cursor-agent",
      version: CURSOR_MOCK_VERSION,
      tokenKey: "apiKey",
      loginCommand: "cursor-agent login",
      where: "cursor.com/cli",
    });
  if (m.id === "codex")
    return programHealth(rt, cfg, {
      name: "Codex",
      bin: "codex-acp",
      version: "2.12.0",
      tokenKey: "apiKey",
      loginCommand: "codex login",
      where: "from this page",
      fromPage: { account: "ChatGPT" },
    });
  if (m.id === "antigravity")
    return programHealth(rt, cfg, {
      name: "Antigravity",
      bin: "agy",
      version: "1.5.17",
      tokenKey: "apiKey",
      loginCommand: "agy",
      where: "from this page",
      fromPage: { account: "Google" },
    });
  if (m.id === "pi") return piHealth(cfg, rt);
  if (m.id === "slack") {
    const need = [
      { key: "botToken", word: "bot token", has: rt.secretsSet.includes("botToken") },
      { key: "appToken", word: "app token", has: rt.secretsSet.includes("appToken") },
      { key: "ownerUserId", word: "member ID", has: Boolean(cfg.ownerUserId) },
    ];
    const missing = need.filter((n) => !n.has);
    const base = [
      check(
        "bot",
        "Bot token",
        need[0]?.has ? "ok" : "problem",
        need[0]?.has ? "Saved" : "Missing",
      ),
      check(
        "app",
        "App token",
        need[1]?.has ? "ok" : "problem",
        need[1]?.has ? "Saved" : "Missing",
      ),
      check(
        "owner",
        "Your member ID",
        need[2]?.has ? "ok" : "problem",
        need[2]?.has ? "Set" : "Missing",
      ),
    ];
    if (missing.length > 0)
      return {
        status: "unavailable",
        message: `Slack is not set up yet. It needs the ${list(missing.map((n) => n.word))}.`,
        fix: "Paste them below. Under each box it says where to find it in Slack.",
        checks: [...base, check("connected", "Connected to Slack", "unknown")],
      };
    if (rt.scenario === "connection_lost")
      return {
        status: "unavailable",
        message: "polvo lost its connection to Slack.",
        fix: "Slack may be having trouble, or a token was revoked. Check again in a minute. If it stays down, paste fresh tokens below.",
        checks: [
          ...base,
          check("connected", "Connected to Slack", "problem", "No answer since 09:41"),
        ],
      };
    return {
      status: "ok",
      message: "Working. Connected to Slack as polvo-bot.",
      detail: { workspace: "cobu-co" },
      checks: [...base, check("connected", "Connected to Slack", "ok", "In the cobu-co workspace")],
    };
  }
  if (m.id === "github") {
    // The scenario follows the GitHub screen (connect, disconnect, Demo states there).
    const c = connectionFor(isGithubScenario(rt.scenario) ? rt.scenario : "no_token", Date.now());
    const token = check(
      "token",
      "Bot account token",
      c.status === "ok" ? "ok" : c.status === "missing" ? "unknown" : "problem",
      c.login ? `Signed in as ${c.login}` : undefined,
    );
    if (c.status === "missing")
      return {
        status: "unavailable",
        message: "GitHub is not connected yet.",
        fix: "Open Settings, then GitHub, and follow the steps to connect a bot account.",
        checks: [token],
      };
    if (c.status === "expired" || c.status === "invalid")
      return { status: "unavailable", message: c.message, fix: c.fix, checks: [token] };
    if (c.status !== "ok")
      return { status: "degraded", message: c.message, fix: c.fix, checks: [token] };
    return { status: "ok", message: c.message, checks: [token] };
  }
  if (m.id === "crabagent") return crabagentHealth(cfg, rt);
  if (m.id === "elevenlabs") {
    const key = rt.secretsSet.includes("apiKey");
    if (!key)
      return {
        status: "unavailable",
        message: "No ElevenLabs API key yet. Add it, then press Set up.",
        checks: [check("key", "ElevenLabs key", "problem", "Not saved")],
      };
    return {
      status: "ok",
      message: "Ready for calls. ElevenLabs has not reached Polvo yet.",
      checks: [check("key", "ElevenLabs key", "ok", "Works")],
    };
  }
  // research
  const hasKey = rt.secretsSet.includes("sonarKey");
  const keyless = check(
    "feeds",
    "Feeds and YouTube",
    rt.scenario === "source_down" ? "problem" : "ok",
  );
  const github = check(
    "github",
    "GitHub",
    "ok",
    rt.secretsSet.includes("githubToken") ? "With your token" : "Without a token (slower)",
  );
  if (!hasKey)
    return {
      status: "degraded",
      message: "Research cannot search the web yet: it needs a web search key.",
      fix: "Paste a web search key below. Feeds and GitHub work without one.",
      checks: [check("search", "Web search key", "problem", "Missing"), keyless, github],
    };
  if (rt.scenario === "source_down")
    return {
      status: "degraded",
      message: "One source is not answering: the YouTube feeds.",
      fix: "Digests skip it until it is back. Check again later.",
      checks: [
        check("search", "Web search key", "ok", "Saved"),
        { ...keyless, note: "Not answering" },
        github,
      ],
    };
  return {
    status: "ok",
    message: "Working. Web search, feeds and GitHub all answer.",
    checks: [check("search", "Web search key", "ok", "Saved"), keyless, github],
  };
}

function requiredBy(ctx: MockContext, id: string): AutomationRow[] {
  return inSpace<AutomationRow>(ctx, T.automations).filter(
    (a) => a.enabled && a.nodes.some((n) => n.type.startsWith(`${id}.`)),
  );
}

/** As the engine's `autonomyUnsupported`: why a harness never works without asking. */
export const autonomyUnsupported = (name: string): string =>
  `${name} cannot work without asking in polvo. What its own skip-permissions mode does to the deny rules and to polvo's tools has not been checked, so its runs ask as usual. Where its plugin has an Approvals setting, "auto" there lets it answer its own requests.`;

/** The harnesses that run on the space's own sign-in, with no model proxy in between. */
const OWN_SIGN_IN = ["codex", "antigravity"];

/** The harnesses that reach their models through polvo's proxy and may work without asking. */
const PROXIED_AUTONOMY = ["claude", "pi"];

/**
 * As the engine's `harnessAutonomyRefusal`: Claude, pi, Codex and Antigravity may; the mock plays
 * the space's own sign-in for the last two.
 */
function autonomyRefusal(h: { id: string; name: string }): string | null {
  return PROXIED_AUTONOMY.includes(h.id) || OWN_SIGN_IN.includes(h.id)
    ? null
    : autonomyUnsupported(h.name);
}

/**
 * As the engine's `ownLoginWarning`: under the agent's switch for Codex and Antigravity, on or off.
 * The mock plays both signed in, so each names the other.
 */
export const ownLoginWarning = (h: { id: string; name: string }): string | null => {
  if (!OWN_SIGN_IN.includes(h.id)) return null;
  const other = h.id === "codex" ? "Antigravity" : "Codex";
  return `${h.name} works without asking: it can read and copy this space's ${h.name} sign-in, and this space's ${other} sign-in too. polvo's sandbox and network rules are the only boundary.`;
};

/** `GET /agent-editor/options` programs: every harness plugin, switched on or not, and why not ready. */
export function programOptions(ctx: MockContext): AgentProgramOption[] {
  const out: AgentProgramOption[] = [];
  for (const m of pluginManifests) {
    if (!m.provides.includes("harness")) continue;
    const dto = toDto(ctx, m.id);
    const on = dto.state.enabled;
    const ok = on && dto.status.health?.status === "ok";
    for (const h of m.contributes.harnesses)
      out.push({
        id: h.id,
        name: h.name,
        enabled: on,
        ready: ok,
        reason: ok
          ? null
          : on
            ? (dto.status.health?.message ?? `${h.name} is not ready.`)
            : `${m.name} is switched off. Switch it on in Plugins to use it.`,
        models: on ? harnessModels(h, dto.state.config) : [],
        // The real API reads this from each harness's capabilities: Claude, Codex and Antigravity
        // always take more folders, Cursor only on a 2026.x CLI. The mock plays an older Cursor
        // CLI, so the single-folder note has a harness to show on.
        manyFolders: h.id !== "cursor",
        // As the real API: Claude Code, Codex, Antigravity and pi.
        autonomy: autonomyRefusal(h) === null,
        autonomyReason: autonomyRefusal(h),
        autonomyWarning: ownLoginWarning(h),
      });
  }
  return out;
}

/** One lock as the Cursor plugin's `checkLock` words it: not checked yet, or the last check failed. */
const checkLockOf = (checked: boolean | undefined, failed: boolean | undefined, button: string) => {
  if (checked) return null;
  const press = `Press ${button} to check this Cursor CLI.`;
  return failed ? `The last check did not pass. ${press}` : `Not checked yet. ${press}`;
};

/**
 * As the real API (the Cursor plugin's `continueLock` and `toolsLock`): toggles kept off for now,
 * by key, with why. Each toggle has its own check.
 */
function locksOf(id: string, rt: PluginRuntimeRow): Record<string, string> {
  if (id !== "cursor") return {};
  const out: Record<string, string> = {};
  const resume = checkLockOf(rt.resumeChecked, rt.resumeFailed, "Check continue");
  if (resume) out.continueChats = resume;
  const tools = checkLockOf(rt.toolsChecked, rt.toolsFailed, "Check tools");
  if (tools) out.appTools = tools;
  return out;
}

/** The SubQ Savant models as the crabagent plugin lists them. */
const SUBQ_NAMES: Record<string, string> = {
  "subq-savant-1.4": "SubQ Savant 1.4",
  "subq-savant-latest": "SubQ Savant latest",
};

function harnessModels(
  harness: Pick<HarnessDto, "id" | "models">,
  config: Record<string, unknown>,
): HarnessDto["models"] {
  const provider =
    typeof config.provider === "string"
      ? config.provider
      : harness.id === "pi"
        ? "anthropic"
        : "openrouter";
  const byId = new Map(harness.models.map((model) => [model.id, model]));
  let ids: string[];
  if (harness.id === "crabagent") {
    const keys = providerSettingsKeys(provider);
    ids = modelIdsFromSetting(config.models ?? config[keys.models]);
    if (ids.length === 0) ids = modelIdsFromSetting(CRABAGENT_MODEL_IDS[provider]);
    // As the plugin (models.ts): every model carries its compaction target, the plugin's
    // `compactAt` or crabagent's own 40 %, and SubQ Savant its true window (#644). The mock reads
    // no `modelContext` lines.
    const target = Number(config.compactAt);
    const compactAtPct = Number.isInteger(target) && target >= 1 && target <= 100 ? target : 40;
    return ids.map((id) => ({
      ...(byId.get(id) ?? { id, name: SUBQ_NAMES[id] ?? id }),
      ...(SUBQ_NAMES[id] ? { contextWindowTokens: 4_000_000 } : {}),
      compactAtPct,
    }));
  } else if (harness.id === "pi" && provider === "openrouter") {
    ids = [
      ...new Set(
        [...byId.keys()]
          .filter((id) => id.includes("/"))
          .concat(modelIdsFromSetting(config.models)),
      ),
    ];
  } else {
    return harness.models;
  }
  return ids.map((id) => byId.get(id) ?? { id, name: id });
}

function toDto(ctx: MockContext, id: string): PluginDto {
  const manifest = manifestOf(id);
  const state = stateOf(ctx, id);
  const rt = runtimeOf(ctx, id);
  const health = {
    ...healthOf(manifest, effectiveConfig(manifest, state.config), rt),
    checkedAt: rt.checkedAt,
  };
  // A locked toggle is sent off, whatever is stored, so the page never shows on what does not work.
  const locked = locksOf(id, rt);
  const config = { ...state.config };
  for (const k of Object.keys(locked)) config[k] = false;
  return {
    ...manifest,
    state: {
      ...state,
      config,
      secretsSet: rt.secretsSet,
      ...(Object.keys(locked).length ? { locked } : {}),
    },
    status: {
      enabled: state.enabled,
      health,
      requiredBy: requiredBy(ctx, id).map((a) => a.id),
    },
  };
}

/** What each setting must look like. The words are what the real API will say. */
const FORMAT: Record<string, (value: string) => string | null> = {
  "claude.token": (v) =>
    v.startsWith("sk-ant-")
      ? null
      : "That does not look like a Claude token. It starts with sk-ant-. Run `claude setup-token` to get one.",
  "cursor.apiKey": (v) =>
    v.length >= 20 ? null : "That key looks too short. Copy the whole key from Cursor.",
  "slack.botToken": (v) =>
    v.startsWith("xoxb-")
      ? null
      : "That is not a bot token. A bot token starts with xoxb-. Look under OAuth & Permissions.",
  "slack.appToken": (v) =>
    v.startsWith("xapp-")
      ? null
      : "That is not an app token. An app token starts with xapp-. Look under Basic Information.",
  "slack.ownerUserId": (v) =>
    /^[UW][A-Z0-9]{8,}$/.test(v)
      ? null
      : "A member ID looks like U01ABCDE23. Copy it from your Slack profile.",
  "research.sonarKey": (v) =>
    v.startsWith("pplx-") ? null : "A web search key starts with pplx-. Copy the whole key.",
  "research.githubToken": (v) =>
    v.startsWith("ghp_") || v.startsWith("github_pat_")
      ? null
      : "A GitHub token starts with ghp_ or github_pat_.",
};

function validate(
  ctx: MockContext,
  m: PluginManifest,
  patch: {
    config?: Record<string, unknown> | undefined;
    secrets?: Record<string, string> | undefined;
  },
) {
  const issues: { key: string; message: string }[] = [];
  const fields = new Map(m.settings.fields.map((f) => [f.key, f]));
  for (const [key, value] of Object.entries(patch.config ?? {})) {
    const f = fields.get(key);
    if (!f || f.kind === "secret") {
      issues.push({ key, message: "This plugin has no such setting." });
      continue;
    }
    if (value === "" || value === undefined || value === null) continue;
    if (f.kind === "number") {
      if (typeof value !== "number" || !Number.isFinite(value))
        issues.push({ key, message: "Enter a number." });
      else if (key === "maxStories" && (value < 1 || value > 50 || !Number.isInteger(value)))
        issues.push({ key, message: "Choose a whole number from 1 to 50." });
    } else if (f.kind === "toggle") {
      if (typeof value !== "boolean") issues.push({ key, message: "Switch it on or off." });
    } else if (typeof value !== "string") {
      issues.push({ key, message: "Enter text." });
    } else if (f.kind === "select") {
      if (Array.isArray(f.options)) {
        if (!f.options.some((o) => o.value === value))
          issues.push({ key, message: "Pick one of the choices." });
      } else if (f.options.from === "agents") {
        if (!inSpace<AgentRow>(ctx, T.agents).some((a) => a.id === value))
          issues.push({ key, message: "That agent is not in this space any more." });
      }
    } else {
      const bad = FORMAT[`${m.id}.${key}`]?.(value.trim());
      if (bad) issues.push({ key, message: bad });
    }
  }
  for (const [key, value] of Object.entries(patch.secrets ?? {})) {
    const f = fields.get(key);
    if (!f || f.kind !== "secret") {
      issues.push({ key, message: "This plugin has no such key." });
    } else if (value.trim() === "") {
      issues.push({ key, message: "Paste the value, or cancel to keep the saved one." });
    } else {
      const bad = FORMAT[`${m.id}.${key}`]?.(value.trim());
      if (bad) issues.push({ key, message: bad });
    }
  }
  return issues;
}

const delay = (ctx: MockContext, ms: number) => new Promise<void>((r) => ctx.later(ms, r));

/** The Cursor plugin's two checks, each proving one toggle; as the real plugin and kernel. */
const CURSOR_CHECKS = {
  checkResume: {
    key: "continueChats",
    checked: "resumeChecked",
    failed: "resumeFailed",
    setting: "Continue chats",
    passed: "Cursor continued a chat and remembered the first prompt.",
    fails: "The first prompt failed (no result).",
    tookMs: 9400,
  },
  checkTools: {
    key: "appTools",
    checked: "toolsChecked",
    failed: "toolsFailed",
    setting: "Polvo's tools",
    passed: "Cursor called polvo's test tool, and could not call a tool polvo did not allow.",
    fails: "Cursor did not call polvo's test tool: it did not load the server or refused the call.",
    tookMs: 7800,
  },
} as const;

function cursorCheck(
  ctx: MockContext,
  rt: PluginRuntimeRow,
  actionId: keyof typeof CURSOR_CHECKS,
): PluginActionResult {
  const c = CURSOR_CHECKS[actionId];
  const passed = rt.scenario !== "try_fails";
  ctx.db
    .table<PluginRuntimeRow>(RUNTIME)
    .update(rt.id, { [c.checked]: passed, [c.failed]: !passed });
  if (!passed) {
    // As the kernel after a button: a stored "on" whose lock is final is switched off and saved.
    const row = ctx.db.table<PluginStateRow>(T.pluginStates).get(`${ctx.space()}:cursor`);
    if (row?.config[c.key] === true)
      ctx.db
        .table<PluginStateRow>(T.pluginStates)
        .update(row.id, { config: { ...row.config, [c.key]: false } });
    return { ok: false, message: `${c.fails} ${c.setting} stays off.` };
  }
  const on = stateOf(ctx, "cursor").config[c.key] === true;
  return {
    ok: true,
    message: `${c.passed} ${on ? `${c.setting} is on` : `Switch on ${c.setting} and save to use it`} with Cursor ${CURSOR_MOCK_VERSION}.`,
    tookMs: c.tookMs,
  };
}

async function runAction(
  ctx: MockContext,
  id: string,
  actionId: string,
): Promise<PluginActionResult> {
  const m = manifestOf(id);
  if (!m.settings.actions.some((a) => a.id === actionId)) throw notFound("Action");
  const dto = toDto(ctx, id);
  const rt = runtimeOf(ctx, id);
  await delay(ctx, 1200);
  const health = dto.status.health;
  if (health && health.status === "unavailable")
    return {
      ok: false,
      message: health.message,
      ...(health.fix ? { fix: health.fix } : {}),
    };
  if (id === "cursor" && (actionId === "checkResume" || actionId === "checkTools"))
    return cursorCheck(ctx, rt, actionId);
  if (id === "claude" || id === "cursor") {
    const name = m.name;
    if (rt.scenario === "try_fails")
      return {
        ok: false,
        message: `${name} started, but it could not answer: “Your credit balance is too low to run this.”`,
        fix: `Add credit to the account ${name} is signed in with, or paste a token from another account below.`,
      };
    return {
      ok: true,
      message: `${name} answered.`,
      reply: "Hello! I can hear you. Everything on this side is working.",
      tookMs: 2300,
    };
  }
  if (id === "slack")
    return { ok: true, message: "Slack answered: the bot is signed in as polvo-bot.", tookMs: 480 };
  if (id === "elevenlabs")
    return {
      ok: true,
      message:
        actionId === "setUp"
          ? "Voice calls are set up: ElevenLabs holds the new voice key, and Polvo keeps only a hash of it. Switching the plugin off stops the key only until it is on again; only Regenerate key replaces it. Press Check next."
          : actionId === "regenerate"
            ? "A new voice key is in place on ElevenLabs. The old key no longer works. Switching the plugin off stops the key only until it is on again; only Regenerate key replaces it."
            : "The check passed. ElevenLabs takes the key, and the voice address answers.",
      tookMs: 900,
    };
  if (rt.scenario === "source_down")
    return {
      ok: true,
      message: "The search worked, but the YouTube feeds did not answer.",
      reply: "“What is agentic engineering?” on polvera.org, plus 2 more results.",
      tookMs: 3100,
    };
  return {
    ok: true,
    message: "The search worked.",
    reply: "“What is agentic engineering?” on polvera.org, plus 2 more results.",
    tookMs: 2100,
  };
}

/** Plugins: host-level manifests joined with this space's enablement. Harnesses come from them. */
export const routes = [
  // Each provider's own list (#766); OpenAI's only with its key saved, as the API reads it.
  route("GET", "/plugins/:id/model-catalog/:provider", (ctx) => {
    const provider = ctx.params.provider ?? "";
    const keyed = provider === "openai";
    const items = MODEL_CATALOGS[provider];
    if (!items || (keyed && !runtimeOf(ctx, ctx.params.id ?? "").secretsSet.includes("apiKey_openai")))
      return { available: false, items: [] };
    return { available: true, items };
  }),

  route("GET", "/plugins", (ctx) => ({ items: pluginManifests.map((m) => toDto(ctx, m.id)) })),

  route("GET", "/plugins/:id", (ctx) => toDto(ctx, ctx.params.id ?? "")),

  route("PATCH", "/plugins/:id", (ctx) => {
    const id = ctx.params.id ?? "";
    const m = manifestOf(id);
    const current = toDto(ctx, id);
    const v = parse(pluginPatchInput, ctx.body);
    if (v.config || v.secrets) {
      const issues = validate(ctx, m, v);
      // A locked toggle cannot be switched on (the kernel's `settingLocks`).
      for (const [key, reason] of Object.entries(current.state.locked ?? {}))
        if (v.config?.[key] === true) issues.push({ key, message: reason });
      if (issues.length > 0) throw invalid("Some settings need another look.", { issues });
    }
    const spaceId = ctx.space();
    const states = ctx.db.table<PluginStateRow>(T.pluginStates);
    const enabled = v.enabled ?? current.state.enabled;
    const enabling = enabled && !current.state.enabled;
    const disabling = !enabled && current.state.enabled;
    const config = v.config
      ? Object.fromEntries(
          Object.entries(v.config).filter(([, x]) => x !== "" && x !== undefined && x !== null),
        )
      : current.state.config;
    const row: PluginStateRow = {
      id: `${spaceId}:${id}`,
      spaceId,
      pluginId: id,
      enabled,
      enabledAt: enabled ? (current.state.enabledAt ?? ctx.now()) : null,
      config,
    };
    if (states.get(row.id)) states.update(row.id, row);
    else states.insert(row);
    const rt = runtimeOf(ctx, id);
    const patch: Partial<PluginRuntimeRow> = {};
    if (v.secrets) {
      const slots = new Set(rt.secretsSet);
      for (const [key, value] of Object.entries(v.secrets)) {
        if (value) slots.add(key);
        else slots.delete(key);
      }
      patch.secretsSet = [...slots];
    }
    if (v.config || v.secrets) patch.checkedAt = ctx.now();
    if (Object.keys(patch).length > 0) ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, patch);
    if (enabling) for (const b of current.contributes.bundles) installEntry(ctx, b);
    if (disabling) {
      // PLG-3: automations that use its steps are switched off, and stay off when it comes back.
      for (const a of requiredBy(ctx, id))
        ctx.db
          .table<AutomationRow>(T.automations)
          .update(a.id, { enabled: false, updatedAt: ctx.now() });
    }
    return toDto(ctx, id);
  }),

  route("POST", "/plugins/:id/health", (ctx) => {
    const id = ctx.params.id ?? "";
    manifestOf(id);
    ctx.db.table<PluginRuntimeRow>(RUNTIME).update(runtimeOf(ctx, id).id, { checkedAt: ctx.now() });
    return toDto(ctx, id);
  }),

  route("POST", "/plugins/:id/actions/:action", (ctx) =>
    runAction(ctx, ctx.params.id ?? "", ctx.params.action ?? ""),
  ),

  /** Mock only: pretend the machine is in another state, or forget the saved keys. */
  route("POST", "/plugins/:id/demo", (ctx) => {
    const id = ctx.params.id ?? "";
    manifestOf(id);
    const v = (ctx.body ?? {}) as { scenario?: string; forgetSecrets?: boolean };
    const rt = runtimeOf(ctx, id);
    const patch: Partial<PluginRuntimeRow> = {};
    if (v.scenario !== undefined) {
      if (!SCENARIOS[id]?.some((s) => s.id === v.scenario))
        throw new HttpError("validation_error", "Unknown demo state");
      patch.scenario = v.scenario as PluginScenario;
    }
    if (v.forgetSecrets) Object.assign(patch, { secretsSet: [], loginKept: false });
    // A new demo state starts without a pretend install running or failed.
    if (v.scenario !== undefined)
      Object.assign(patch, {
        installStartedAt: undefined,
        installError: undefined,
        signIn: undefined,
      });
    ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, { ...patch, checkedAt: ctx.now() });
    return toDto(ctx, id);
  }),

  route("GET", "/plugins/:id/install", (ctx) => installDto(ctx, ctx.params.id ?? "")),

  route("POST", "/plugins/:id/install", (ctx) => {
    const id = ctx.params.id ?? "";
    const now = installDto(ctx, id);
    if (now.state !== "installing" && now.installed !== now.pinned)
      ctx.db
        .table<PluginRuntimeRow>(RUNTIME)
        .update(runtimeOf(ctx, id).id, { installStartedAt: ctx.now(), installError: undefined });
    return installDto(ctx, id);
  }),

  route("GET", "/plugins/:id/sign-in", (ctx) => signInDto(ctx, ctx.params.id ?? "")),

  route("POST", "/plugins/:id/sign-in", (ctx) => {
    const id = ctx.params.id ?? "";
    const now = signInDto(ctx, id);
    if (!now.installed)
      throw conflict(`${now.name} is not installed on this server yet. Install it first.`);
    const running = ["starting", "waiting", "checking"].includes(now.session?.state ?? "");
    if (!running)
      ctx.db.table<PluginRuntimeRow>(RUNTIME).update(runtimeOf(ctx, id).id, {
        signIn: {
          id: ctx.uuid(),
          state: "starting",
          at: ctx.now(),
          expiresAt: new Date(Date.parse(ctx.now()) + 10 * 60_000).toISOString(),
          error: null,
        },
      });
    return signInDto(ctx, id);
  }),

  route("POST", "/plugins/:id/sign-in/code", (ctx) => {
    const id = ctx.params.id ?? "";
    const v = parse(harnessSignInCodeInput, ctx.body);
    const now = signInDto(ctx, id);
    if (!now.session || now.session.id !== v.sessionId)
      throw new HttpError("not_found", "That sign-in is over. Start again to get a new link.");
    if (now.session.state !== "waiting") throw conflict("That sign-in is not waiting for a code.");
    const bad = (message: string) =>
      invalid(message, { reason: "bad_code", issues: [{ key: "code", message }] });
    const pasted = v.code.trim();
    let refused: boolean;
    if (id === "claude") {
      const [first, second, ...rest] = pasted.split("#");
      if (!first || !second || rest.length > 0 || first.length < 8) throw bad(WHOLE_CODE);
      if (second !== MOCK_SIGN_IN_STATE)
        throw bad(
          "That code belongs to another sign-in. Open the link shown here, then paste the code it gives you.",
        );
      refused = first.startsWith("refused");
    } else {
      // Antigravity: the authorization code, or the whole address Google sent the owner to.
      if (!now.session.paste) throw conflict("That sign-in is not waiting for a code.");
      if (pasted.length < 8 || !pasted.endsWith(MOCK_SIGN_IN_STATE))
        throw bad(
          "That is not this sign-in's code. Paste the authorization code, or the full address of the page Google sent you to.",
        );
      refused = pasted.startsWith("refused");
    }
    const rt = runtimeOf(ctx, id);
    ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, {
      signIn: { ...rt.signIn!, state: "checking", at: ctx.now(), accepted: !refused },
    });
    return signInDto(ctx, id);
  }),

  route("POST", "/plugins/:id/sign-in/cancel", (ctx) => {
    const id = ctx.params.id ?? "";
    const v = parse(harnessSignInCancelInput, ctx.body);
    const now = signInDto(ctx, id);
    if (!now.session || now.session.id !== v.sessionId)
      throw new HttpError("not_found", "That sign-in is over.");
    if (["starting", "waiting", "checking"].includes(now.session.state)) {
      const rt = runtimeOf(ctx, id);
      ctx.db.table<PluginRuntimeRow>(RUNTIME).update(rt.id, {
        signIn: { ...rt.signIn!, state: "cancelled", at: ctx.now() },
      });
    }
    return signInDto(ctx, id);
  }),

  /** Removes a kept sign-in (Codex, Antigravity). 404 for a plugin that keeps none. */
  route("POST", "/plugins/:id/sign-out", (ctx) => {
    const id = ctx.params.id ?? "";
    const now = signInDto(ctx, id);
    if (now.slot !== null) throw notFound("A sign-in to remove for that plugin");
    ctx.db
      .table<PluginRuntimeRow>(RUNTIME)
      .update(runtimeOf(ctx, id).id, { loginKept: false, checkedAt: ctx.now() });
    return signInDto(ctx, id);
  }),

  route("GET", "/harnesses", (ctx) => {
    const on = enabledPlugins(ctx);
    const out: HarnessDto[] = [];
    for (const m of pluginManifests)
      if (on.has(m.id))
        for (const h of m.contributes.harnesses)
          out.push({ ...h, pluginId: m.id, models: harnessModels(h, stateOf(ctx, m.id).config) });
    return { items: out };
  }),
];
