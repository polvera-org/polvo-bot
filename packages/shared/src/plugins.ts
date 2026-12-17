import { z } from "zod";

import { isoDate } from "./common.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`).
 *
 * Plugins are first-party bundles enabled per space. A manifest says which extension points a
 * plugin contributes to. v1 ships four: Claude and Cursor (harnesses), Slack (channel and
 * trigger), Research (automation nodes, a bundled automation and skills; data-only).
 */

export const EXTENSION_POINTS = [
  "harness",
  "tool_provider",
  "channel",
  "automation_node",
  "bundled_content",
  "ui",
] as const;
export const extensionPoint = z.enum(EXTENSION_POINTS);
export type ExtensionPoint = z.infer<typeof extensionPoint>;

export const harnessContribution = z.object({
  id: z.string(),
  name: z.string(),
  models: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Whether the harness reports cost; false = budgets are estimates. */
  reportsCost: z.boolean(),
  /** Whether it can do untrusted runs (GitHub reviews and fixes). Absent: it cannot. */
  untrusted: z.boolean().optional(),
  /** Whether it takes extra folders beside its working folder. Absent: it does not. */
  extraDirs: z.boolean().optional(),
});
export type HarnessContribution = z.infer<typeof harnessContribution>;

export const automationNodeKind = z.enum(["trigger", "action"]);
export type AutomationNodeKind = z.infer<typeof automationNodeKind>;

export const automationNodeTypeSchema = z.object({
  /** Namespaced: `<pluginId>.<name>` or `core.<name>`. */
  type: z.string(),
  kind: automationNodeKind,
  label: z.string(),
  description: z.string(),
  pluginId: z.string().nullable(),
});
export type AutomationNodeType = z.infer<typeof automationNodeTypeSchema>;

/**
 * Settings form as data (mirrors `SettingsSchema` in `@polvo/kernel`, `points/ui.ts`). A secret
 * field is stored as a credential, never in `config`, and is write-only: the API says only
 * whether one is saved (`state.secretsSet`).
 *
 * Provisional additions the kernel does not have yet: `advanced` (tucked under "Advanced") and
 * `help` on an action. The adapter that serves `GET /plugins` fills them from the manifest.
 */
const fieldBase = {
  key: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,47}$/),
  label: z.string().min(1),
  /** One line on what it is and where to find the value. */
  help: z.string().optional(),
  required: z.boolean().optional(),
  advanced: z.boolean().optional(),
};
export const settingsFieldSchema = z.discriminatedUnion("kind", [
  z.object({ ...fieldBase, kind: z.literal("text"), default: z.string().optional() }),
  z.object({ ...fieldBase, kind: z.literal("number"), default: z.number().optional() }),
  z.object({ ...fieldBase, kind: z.literal("toggle"), default: z.boolean().optional() }),
  z.object({
    ...fieldBase,
    kind: z.literal("select"),
    /** A fixed list, or ids the web app loads from the space. */
    options: z.union([
      z
        .array(
          z.object({
            value: z.string(),
            label: z.string(),
            /** Shown under the control, as a warning, while this option is the chosen one. */
            warn: z.string().optional(),
          }),
        )
        .min(1),
      z.object({ from: z.enum(["agents", "workspaces"]) }),
    ]),
    default: z.string().optional(),
  }),
  z.object({ ...fieldBase, kind: z.literal("secret"), credentialType: z.string() }),
]);
export type SettingsField = z.infer<typeof settingsFieldSchema>;

export const settingsActionSchema = z.object({
  id: z.string(),
  /** The button's words, in the owner's voice: "Try it". */
  label: z.string(),
  /** One line under the button: what pressing it does. */
  help: z.string().optional(),
});
export type SettingsAction = z.infer<typeof settingsActionSchema>;

export const settingsSchema = z.object({
  fields: z.array(settingsFieldSchema).default([]),
  actions: z.array(settingsActionSchema).default([]),
});
export type SettingsSchema = z.infer<typeof settingsSchema>;

/**
 * What the owner does outside polvo before the settings work, as data (Slack: create the app from
 * a manifest, copy two tokens). The settings screen shows it above the fields.
 */
export const pluginSetupGuideSchema = z.object({
  title: z.string(),
  intro: z.string(),
  steps: z.array(
    z.object({
      title: z.string(),
      body: z.string(),
      /** Text to copy, shown in a code box (the app manifest). */
      copy: z.string().optional(),
    }),
  ),
  /** The permissions it asks for, each with why. */
  scopes: z.array(z.object({ scope: z.string(), why: z.string() })).default([]),
  events: z.array(z.object({ event: z.string(), why: z.string() })).default([]),
  /** The app manifest, as the external service takes it. */
  manifest: z.record(z.string(), z.unknown()).nullable().default(null),
});
export type PluginSetupGuide = z.input<typeof pluginSetupGuideSchema>;

export const pluginManifestSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  /** One line for the list, in the owner's words: what it adds. */
  summary: z.string(),
  description: z.string(),
  provides: z.array(extensionPoint),
  /** "Your agents can…": what it makes possible, in plain words. */
  abilities: z.array(z.string()).default([]),
  /** What the owner must have or do before it works, in plain words. */
  needs: z.array(z.string()).default([]),
  /** Plugin ids that must be switched on in the same space. */
  requires: z.array(z.string()).default([]),
  contributes: z.object({
    harnesses: z.array(harnessContribution).default([]),
    channels: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
    automationNodes: z.array(automationNodeTypeSchema).default([]),
    /** Tools agents may be given, `name` is the tool's id (`research_web`). */
    tools: z
      .array(z.object({ name: z.string(), label: z.string(), description: z.string() }))
      .default([]),
    /** Market entry ids this plugin installs when enabled. */
    bundles: z.array(z.string()).default([]),
  }),
  settings: settingsSchema.default({ fields: [], actions: [] }),
  /** Steps outside polvo before the settings work. Null when there are none. */
  setupGuide: pluginSetupGuideSchema.nullable().optional(),
  /** @deprecated Keys now live in `settings` (secret fields). Always empty. */
  needsCredentials: z.array(z.string()).default([]),
  /** The kernel contract version the plugin targets. For display. */
  apiVersion: z.number().int().optional(),
  /** Phosphor icon name, e.g. "github-logo". Absent: the page uses a generic icon. */
  icon: z.string().optional(),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

/** Per-space enablement. */
export const pluginStateSchema = z.object({
  pluginId: z.string(),
  enabled: z.boolean(),
  enabledAt: isoDate.nullable(),
  config: z.record(z.string(), z.unknown()),
});
export type PluginState = z.infer<typeof pluginStateSchema>;

/**
 * What `GET /plugins` sends as `state`: the stored state plus which secrets are saved (never
 * values), and the toggles the plugin keeps off for now (`locked`, by key: why). A locked toggle is
 * sent as off whatever is stored, so the page never shows on what does not work.
 */
export type PluginStateDto = PluginState & {
  secretsSet: string[];
  locked?: Record<string, string>;
};

/**
 * One line of health: installed, version, signed in. `PluginHealth` in the kernel has `status`,
 * `message` and `detail`; `fix` and `checks` are provisional additions so a failure says what to do.
 */
export const pluginHealthSchema = z.object({
  status: z.enum(["ok", "degraded", "unavailable"]),
  /** One honest sentence with the reason: "Claude Code is installed but not signed in." */
  message: z.string(),
  /** What to do about it, when there is something to do. May hold `code` spans in backticks. */
  fix: z.string().optional(),
  detail: z.record(z.string(), z.string()).optional(),
  checks: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        state: z.enum(["ok", "problem", "unknown"]),
        note: z.string().optional(),
      }),
    )
    .default([]),
  checkedAt: isoDate,
});
export type PluginHealth = z.infer<typeof pluginHealthSchema>;

/** Kernel `PluginStatus`; `requiredBy` lists the ids of automations that use the plugin. */
export const pluginStatusSchema = z.object({
  enabled: z.boolean(),
  error: z.string().optional(),
  health: pluginHealthSchema.nullable(),
  requiredBy: z.array(z.string()),
  /** One word for the plugins page: off, ok, degraded (failing now and then) or error. */
  state: z.enum(["off", "ok", "degraded", "error"]).default("ok"),
  /** Recent failures of calls into the plugin. Absent when there are none. */
  failures: z
    .object({
      count: z.number().int().nonnegative(),
      windowMs: z.number().int().nonnegative(),
      lastError: z.string(),
      /** What was being called: "health", "tool.execute", "job"… */
      lastOp: z.string(),
      lastAt: isoDate,
      degradedSince: isoDate.nullable(),
    })
    .optional(),
});
/**
 * `state` is optional in the type only, so code that builds a status without it (the web mock)
 * still compiles. The schema always fills it in ("ok") when it parses.
 */
export type PluginStatus = Omit<z.infer<typeof pluginStatusSchema>, "state"> & {
  state?: z.infer<typeof pluginStatusSchema>["state"];
};
/** What the API serves: every field present. */
export type PluginStatusOutput = z.infer<typeof pluginStatusSchema>;

/** `GET /plugins`: manifest joined with this space's state and last health result. */
export const pluginDtoSchema = pluginManifestSchema.extend({
  state: pluginStateSchema.extend({
    secretsSet: z.array(z.string()),
    locked: z.record(z.string(), z.string()).optional(),
  }),
  status: pluginStatusSchema,
});
export type PluginDto = PluginManifest & { state: PluginStateDto; status: PluginStatus };
/** What the API serves: `status.state` present. */
export type PluginDtoOutput = PluginManifest & {
  state: PluginStateDto;
  status: PluginStatusOutput;
};

export const pluginPatchInput = z.object({
  enabled: z.boolean().optional(),
  /** The plugin's non-secret settings (replaces the stored set). */
  config: z.record(z.string(), z.unknown()).optional(),
  /** Secret fields by key. Write-only: stored as credentials and never sent back. */
  secrets: z.record(z.string(), z.string()).optional(),
});
export type PluginPatchInput = z.input<typeof pluginPatchInput>;

/**
 * `validation_error` details for a settings save: one entry per field that needs another look
 * (the kernel's `PluginConfigError.issues`).
 */
export const pluginConfigIssues = z.object({
  issues: z.array(z.object({ key: z.string(), message: z.string() })),
});
export type PluginConfigIssues = z.infer<typeof pluginConfigIssues>;

/** `POST /plugins/:id/actions/:actionId`: what a settings button did. */
export const pluginActionResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  /** On failure: what to do next. */
  fix: z.string().optional(),
  /** On success: what came back (the model's answer to a test prompt). */
  reply: z.string().optional(),
  tookMs: z.number().optional(),
});
export type PluginActionResult = z.infer<typeof pluginActionResultSchema>;

/** `GET /harnesses`: what a session can run on in this space (enabled harness plugins). */
export type HarnessDto = HarnessContribution & { pluginId: string };
export const harnessDtoSchema = harnessContribution.extend({ pluginId: z.string() });

/**
 * `GET|POST /plugins/:id/install`: the harness CLI this server installs for a harness plugin (the
 * workspace container: pinned, under /opt/polvo-harness). `managed: false` on any other host,
 * where the owner installs the CLI and nothing here applies.
 */
export const harnessInstallSchema = z.object({
  pluginId: z.string(),
  /** "Claude Code", "Cursor CLI". */
  name: z.string(),
  managed: z.boolean(),
  /** The version this release of polvo installs. */
  pinned: z.string(),
  /** The version installed and in use; null when none is (or not managed). */
  installed: z.string().nullable(),
  state: z.enum(["idle", "installing", "failed"]),
  phase: z.enum(["download", "verify", "unpack", "switch"]).nullable(),
  receivedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative().nullable(),
  /** The last install's failure, written for the owner. */
  error: z.string().nullable(),
  /**
   * A plugin with more than one thing to install (Claude Code: the CLI and its ACP adapter): the
   * other parts that are not at their pinned version yet, by name and version. Install does them too.
   */
  missing: z.array(z.string()).optional(),
});
export type HarnessInstallDto = z.infer<typeof harnessInstallSchema>;

/**
 * `GET|POST /plugins/:id/sign-in`: signing a harness CLI in from the app (Claude Code's
 * `setup-token`, Codex's and Antigravity's own sign-in, run on the server). `available: false`
 * with a `reason` where the server cannot (outside the workspace container) or while someone else
 * is signing in; the page then offers pasting a token. `session` is the caller's own sign-in,
 * running or just ended. `POST /plugins/:id/sign-out` removes a kept sign-in (`signedIn`).
 */
export const harnessSignInStateSchema = z.enum([
  "starting",
  "waiting",
  "checking",
  "signed_in",
  "failed",
  "cancelled",
  "expired",
]);
export type HarnessSignInState = z.infer<typeof harnessSignInStateSchema>;
export const harnessSignInSchema = z.object({
  pluginId: z.string(),
  name: z.string(),
  available: z.boolean(),
  reason: z.string().nullable(),
  /** The CLI is installed where the sign-in runs it; false: install it first. */
  installed: z.boolean(),
  /**
   * The plugin's secret field the token is saved in: the one a pasted token goes to. Null for a
   * sign-in that keeps a login file on the server instead (Codex, Antigravity): see `signedIn`.
   */
  slot: z.string().nullable(),
  /** A sign-in kept as a login file: whether this space has one. Null for a token sign-in. */
  signedIn: z.boolean().nullable(),
  session: z
    .object({
      id: z.string().uuid(),
      state: harnessSignInStateSchema,
      /** The sign-in link while the server waits; always https on the vendor's pages. */
      url: z.string().url().nullable(),
      /** A one-time code to type on the page the link opens (Codex); null when there is none. */
      code: z.string().max(64).nullable(),
      /** Whether a code is pasted back here (`/sign-in/code`); false: the page finishes it alone. */
      paste: z.boolean(),
      expiresAt: z.string(),
      /** What went wrong, written for the owner. */
      error: z.string().nullable(),
    })
    .nullable(),
});
export type HarnessSignInDto = z.infer<typeof harnessSignInSchema>;

/** `POST /plugins/:id/sign-in/code`: the code the sign-in page showed, pasted. Never echoed. */
export const harnessSignInCodeInput = z.object({
  sessionId: z.string().uuid(),
  code: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[\x20-\x7e\t\r\n]+$/, "Paste the code as it was shown."),
});
export type HarnessSignInCodeInput = z.infer<typeof harnessSignInCodeInput>;

/** `POST /plugins/:id/sign-in/cancel`. */
export const harnessSignInCancelInput = z.object({ sessionId: z.string().uuid() });
export type HarnessSignInCancelInput = z.infer<typeof harnessSignInCancelInput>;

/**
 * The model providers with a model list: `GET /plugins/:id/model-catalog/:provider`. Others
 * (Anthropic, an OpenAI-compatible server the owner names) have none.
 */
export const MODEL_CATALOG_PROVIDERS = ["openrouter", "opencode-go", "opencode", "subq", "openai"] as const;
export type ModelCatalogProvider = (typeof MODEL_CATALOG_PROVIDERS)[number];

export const modelCatalogSchema = z.object({
  available: z.boolean(),
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      price: z
        .object({
          inputMicrousdPerMTok: z.number().int().nonnegative(),
          outputMicrousdPerMTok: z.number().int().nonnegative(),
          cacheReadMicrousdPerMTok: z.number().int().nonnegative().optional(),
          cacheWriteMicrousdPerMTok: z.number().int().nonnegative().optional(),
        })
        .optional(),
    }),
  ),
});
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;
