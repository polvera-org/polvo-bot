import {
  normalizeAvatarSeed,
  randomAvatarSeed,
  type AgentCreateInput,
  type AgentPatch,
} from "@polvo/shared";

import type { Agent } from "../../../api";
import { agentSeed } from "../../../lib/agents";
import { monthlyOf, weeklyOf } from "../../settings/shared";
import { lineDiff, hasChanges } from "../../../lib/diff";
import { TRAITS, traitById, traitLines } from "./traits";

/** Everything the editor edits, as the form holds it (text fields stay text until saved). */
export interface EditorForm {
  name: string;
  job: string;
  /**
   * The avatar seed as typed: the one source of the agent's look on every screen. A new agent
   * starts on a random one; renaming never changes it. Null only in drafts from older builds.
   */
  seed: string | null;
  traits: string[];
  instructions: string;
  skills: string[];
  /** The default folder (where each chat starts); "" = none (a scratch folder). */
  workspaceId: string;
  /** The other folders it may use, in order; never the default. Only with a default. */
  extraWorkspaceIds: string[];
  /** Harness id; "" = let polvo choose. */
  harness: string;
  /** Model id; "" = let polvo choose. */
  model: string;
  /** USD as typed; "" = the space's limit applies. */
  perRunLimit: string;
  /** USD a month as typed; stored per week (`weeklyLimitUsd`). One unit everywhere on screen. */
  monthlyLimit: string;
  tools: string[];
  credentialIds: string[];
  directChat: boolean;
  /** May start helper chats (children) and merge their work. */
  canLead: boolean;
  canReadDiagnostics: boolean;
  /** Work without asking: its harness skips its own permission prompts (Claude Code only). */
  autonomy: boolean;
  /** ElevenLabs voice id for calls; "" = the Voice calls plugin's default voice. */
  voiceId: string;
}

/** What a new agent may use unless the owner says otherwise: look and search, nothing that writes. */
export const DEFAULT_TOOLS = ["read_file", "search"];

export const blankForm = (): EditorForm => ({
  name: "",
  job: "",
  seed: randomAvatarSeed(),
  traits: [],
  instructions: "",
  skills: [],
  workspaceId: "",
  extraWorkspaceIds: [],
  harness: "",
  model: "",
  perRunLimit: "",
  monthlyLimit: "",
  tools: [...DEFAULT_TOOLS],
  credentialIds: [],
  directChat: true,
  canLead: false,
  canReadDiagnostics: false,
  // On by default (owner's decision, 2026-11-23); the API keeps it off where it cannot be on.
  autonomy: true,
  voiceId: "",
});

const usd = (n: number | null | undefined) => (n == null ? "" : String(n));

export const formFromAgent = (a: Agent): EditorForm => ({
  name: a.name,
  job: a.job,
  // the seed every other view draws it from, so the editor opens on the face chat shows
  seed: agentSeed(a),
  traits: a.traits ?? [],
  instructions: a.instructions,
  skills: a.skills,
  workspaceId: a.defaultWorkspaceId ?? "",
  extraWorkspaceIds: (a.workspaceIds ?? []).filter((id) => id !== a.defaultWorkspaceId),
  harness: a.harness ?? "",
  model: a.model ?? "",
  perRunLimit: usd(a.perRunLimitUsd),
  monthlyLimit: usd(monthlyOf(a.weeklyLimitUsd ?? null)),
  tools: a.allowedTools,
  credentialIds: a.credentialIds ?? [],
  directChat: a.directChat,
  canLead: a.canLead ?? false,
  canReadDiagnostics: a.canReadDiagnostics ?? false,
  autonomy: a.autonomy ?? false,
  voiceId: a.voiceId ?? "",
});

/**
 * What an empty seed field stands for: the saved agent's slug (an edit saves no seed, and every
 * view draws it from the slug), or for a new agent the slug of its name (what Create saves).
 */
export const blankSeedOf = (f: Pick<EditorForm, "name">, slug?: string | null): string =>
  slug || normalizeAvatarSeed(f.name) || "new-agent";

/** The seed the avatar is drawn from: the field, or what an empty field stands for. */
export const seedOf = (f: Pick<EditorForm, "seed" | "name">, slug?: string | null): string =>
  f.seed?.trim() || blankSeedOf(f, slug);

/** The seed as the form saves it: normalised, or null for an empty field. */
const savedSeed = (f: Pick<EditorForm, "seed">): string | null => {
  const typed = f.seed?.trim();
  return typed ? normalizeAvatarSeed(typed) || typed : null;
};

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

export function sameForm(a: EditorForm, b: EditorForm): boolean {
  return (
    a.name.trim() === b.name.trim() &&
    a.job.trim() === b.job.trim() &&
    savedSeed(a) === savedSeed(b) &&
    sameList(a.traits, b.traits) &&
    a.instructions === b.instructions &&
    sameList(a.skills, b.skills) &&
    a.workspaceId === b.workspaceId &&
    a.extraWorkspaceIds.join("\n") === b.extraWorkspaceIds.join("\n") &&
    a.harness === b.harness &&
    (a.harness === "" || a.model === b.model) &&
    a.perRunLimit.trim() === b.perRunLimit.trim() &&
    a.monthlyLimit.trim() === b.monthlyLimit.trim() &&
    sameList(a.tools, b.tools) &&
    sameList(a.credentialIds, b.credentialIds) &&
    a.directChat === b.directChat &&
    a.canLead === b.canLead &&
    a.canReadDiagnostics === b.canReadDiagnostics &&
    a.autonomy === b.autonomy &&
    a.voiceId === b.voiceId
  );
}

/**
 * What still holds and what does not (design 9.3), and when turning it on or off takes effect. Shown
 * beside the switch, on or off.
 */
export const AUTONOMY_GUARANTEE =
  "On by default for a new agent. It runs commands and changes files without asking you first, and only where this server has proved its walls: otherwise its runs ask as usual. Damage stays inside this space's files on this server, plus whatever its folders' network setting lets out; the nightly backup is how you get them back. Spending limits and polvo's own approvals still apply. Its deny list holds only in part: it still stops the harness's own file tools, but a shell command gets past it. While one of its runs works, a run of this space that would hold a sign-in or key, such as a Cursor run with a stored key, is not started. Turning it on or off reaches every run that has not started yet, including runs still waiting; a run already working keeps it until it ends.";

/**
 * Why "Work without asking" cannot be turned on for this form, or null when it can. Turning it
 * off is always allowed. The API refuses the same cases with the same words.
 */
export function autonomyBlock(
  program: { autonomy?: boolean; autonomyReason?: string | null } | undefined,
  server: { available: boolean; reason: string | null } | undefined,
): string | null {
  // No `program` is "polvo picks", which is allowed: each run decides once its harness is picked.
  if (program && program.autonomy !== true)
    return program.autonomyReason ?? "This harness cannot work without asking.";
  if (!server) return "This server does not say whether it allows it, so agents always ask.";
  if (!server.available)
    return server.reason ?? "This server does not allow it, so agents always ask.";
  return null;
}

/** "12", "12.5", "$12" → number; "" → null; anything else → undefined (not a number we accept). */
export function parseUsd(text: string): number | null | undefined {
  const t = text.trim().replace(/^\$/, "");
  if (t === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  return Number(t);
}

export interface FormErrors {
  name?: string;
  job?: string;
  perRunLimit?: string;
  monthlyLimit?: string;
  instructions?: string;
  seed?: string;
}

/**
 * What is wrong with the form, by field. `takenNames`: the other agents' names. `savedName`: the
 * edited agent's name as saved; keeping it never counts as taken, even when another agent shares
 * it (the Market once added a second "Ori"), so a duplicate the owner did not make never blocks
 * saving their other changes.
 */
export function validate(f: EditorForm, takenNames: string[], savedName?: string): FormErrors {
  const e: FormErrors = {};
  const name = f.name.trim();
  const same = (n: string) => n.trim().toLowerCase() === name.toLowerCase();
  if (!name) e.name = "Give it a name. It is how you will find it in your chats.";
  else if (name.length > 80) e.name = "Make the name a little shorter (80 letters at most).";
  else if ((savedName === undefined || !same(savedName)) && takenNames.some(same))
    e.name = "You already have an agent with that name. Try another.";
  const job = f.job.trim();
  if (!job) e.job = "Say in one sentence what it is for. polvo starts its instructions from this.";
  else if (job.length > 200) e.job = "Shorten it to one sentence (200 letters at most).";
  if (f.seed?.trim() && !normalizeAvatarSeed(f.seed))
    e.seed = "Use at least one letter or digit, or leave it empty for the default.";
  if (parseUsd(f.perRunLimit) === undefined)
    e.perRunLimit = "Use a number of dollars, like 5 or 2.50.";
  if (parseUsd(f.monthlyLimit) === undefined)
    e.monthlyLimit = "Use a number of dollars, like 20 or 12.50.";
  if (f.instructions.length > 50_000)
    e.instructions = "That is too long. Trim it below 50,000 letters.";
  return e;
}

/** The API fields of a form: one place that turns text into the shapes the contract wants. */
function fields(f: EditorForm) {
  return {
    name: f.name.trim(),
    job: f.job.trim(),
    instructions: f.instructions,
    harness: f.harness || null,
    model: f.harness ? f.model || null : null,
    defaultWorkspaceId: f.workspaceId || null,
    // Every folder, the default first; a null default is Scratch, the rest still extras.
    workspaceIds: [
      ...(f.workspaceId ? [f.workspaceId] : []),
      ...f.extraWorkspaceIds.filter((id) => id !== f.workspaceId),
    ],
    allowedTools: f.tools,
    skills: f.skills,
    avatarSeed: savedSeed(f),
    directChat: f.directChat,
    canLead: f.canLead,
    autonomy: f.autonomy,
    traits: f.traits,
    credentialIds: f.credentialIds,
    perRunLimitUsd: parseUsd(f.perRunLimit) ?? null,
    weeklyLimitUsd: weeklyOf(parseUsd(f.monthlyLimit) ?? null),
    voiceId: f.voiceId || null,
  };
}

/**
 * On, the default, is left out: the API turns it on where the harness allows it and the space's
 * owner creates the agent, so a member's save is not refused for a toggle they never touched.
 */
export function toCreateInput(f: EditorForm, canManageDiagnostics = false): AgentCreateInput {
  const { autonomy, ...all } = fields(f);
  // a new agent's empty seed field is the slug of its name, as the hero shows it
  const rest = {
    ...all,
    avatarSeed: all.avatarSeed ?? blankSeedOf(f),
    ...(canManageDiagnostics ? { canReadDiagnostics: f.canReadDiagnostics } : {}),
  };
  return autonomy ? rest : { ...rest, autonomy };
}

/** Only what differs from the saved agent, so a save never resets what the owner did not touch. */
export function toPatch(base: EditorForm, f: EditorForm, canManageDiagnostics = false): AgentPatch {
  const a = fields(base) as Record<string, unknown>;
  const b = fields(f) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const k of Object.keys(b))
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) patch[k] = b[k];
  if (canManageDiagnostics && base.canReadDiagnostics !== f.canReadDiagnostics)
    patch.canReadDiagnostics = f.canReadDiagnostics;
  return patch;
}

/** A starting outline, written here from the name, the job and the style. Used when the writing help is off. */
export function starterInstructions(name: string, job: string, traitIds: string[]): string {
  const j = job.trim().replace(/[.\s]+$/, "");
  const lower = j ? j[0]!.toLowerCase() + j.slice(1) : "help out where asked";
  return [
    `You are ${name.trim() || "an agent"}, who ${lower}.`,
    "",
    "## How you work",
    "- Make sure you understand what is being asked. If it is unclear, ask one short question first.",
    "- Work in small steps and say what you did, in plain words.",
    "- When you are unsure, say so and say why. Never present a guess as a fact.",
    ...traitLines(traitIds).map((l) => `- ${l}`),
    "",
    "## Ground rules",
    "- Stay inside your job. If a request belongs to someone else on the team, say who.",
    "- Ask before you do anything that cannot be undone.",
    "- End with what you finished and what is left.",
  ].join("\n");
}

export interface Lookups {
  skill: (id: string) => string;
  workspace: (id: string) => string;
  harness: (id: string) => string;
  tool: (id: string) => string;
  login: (id: string) => string;
  /** A voice's name; absent where the voices are not read (the plugin is off). */
  voice?: (id: string) => string;
}

export interface Change {
  key: string;
  label: string;
  before: string;
  after: string;
  /** Instructions: shown as a line diff instead of two strings. */
  lines?: ReturnType<typeof lineDiff>;
}

const list = (ids: string[], name: (id: string) => string) =>
  ids.length === 0 ? "none" : ids.map(name).join(", ");

/** "site (default), api and docs", "Scratch (default) and api", or "Scratch". */
function foldersText(f: Pick<EditorForm, "workspaceId" | "extraWorkspaceIds">, l: Lookups): string {
  const first = f.workspaceId ? l.workspace(f.workspaceId) : "Scratch";
  const names = [`${first}${f.extraWorkspaceIds.length ? " (default)" : ""}`];
  names.push(...f.extraWorkspaceIds.filter((id) => id !== f.workspaceId).map(l.workspace));
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const money = (t: string) =>
  t.trim() === "" ? "the space's limit" : `$${t.trim().replace(/^\$/, "")}`;

const onOff = (on: boolean) => (on ? "On" : "Off");

/** What differs between the saved agent and the form, in words, for the "What changed" sheet. */
export function changeList(base: EditorForm, f: EditorForm, l: Lookups): Change[] {
  const out: Change[] = [];
  const add = (key: string, label: string, before: string, after: string) => {
    if (before !== after) out.push({ key, label, before, after });
  };
  add("name", "Name", base.name.trim(), f.name.trim());
  add("job", "What it is for", base.job.trim(), f.job.trim());
  if (savedSeed(base) !== savedSeed(f))
    out.push({ key: "look", label: "Look", before: "Old look", after: "New look" });
  add(
    "traits",
    "Style",
    list(base.traits, (id) => traitById(id)?.label ?? id),
    list(f.traits, (id) => traitById(id)?.label ?? id),
  );
  if (base.instructions !== f.instructions) {
    const lines = lineDiff(base.instructions, f.instructions);
    if (hasChanges(lines))
      out.push({ key: "instructions", label: "Instructions", before: "", after: "", lines });
  }
  if (!sameList(base.skills, f.skills))
    add("skills", "Skills", list(base.skills, l.skill), list(f.skills, l.skill));
  add("workspace", "Works in", foldersText(base, l), foldersText(f, l));
  add(
    "harness",
    "Thinks with",
    base.harness ? l.harness(base.harness) : "Let polvo choose",
    f.harness ? l.harness(f.harness) : "Let polvo choose",
  );
  if (base.harness === f.harness)
    add("model", "Model", base.model || "Let polvo choose", f.model || "Let polvo choose");
  add("perRun", "Most per run", money(base.perRunLimit), money(f.perRunLimit));
  add("monthly", "Most per month", money(base.monthlyLimit), money(f.monthlyLimit));
  if (!sameList(base.tools, f.tools))
    add("tools", "May use", list(base.tools, l.tool), list(f.tools, l.tool));
  if (!sameList(base.credentialIds, f.credentialIds))
    add(
      "logins",
      "Saved logins",
      list(base.credentialIds, l.login),
      list(f.credentialIds, l.login),
    );
  add(
    "directChat",
    "In your chats",
    base.directChat ? "Yes" : "No, only other agents ask it",
    f.directChat ? "Yes" : "No, only other agents ask it",
  );
  add(
    "canLead",
    "Can lead",
    base.canLead ? "Yes, starts helpers and merges their work" : "No",
    f.canLead ? "Yes, starts helpers and merges their work" : "No",
  );
  add(
    "canReadDiagnostics",
    "Can read Polvo's diagnostics",
    onOff(base.canReadDiagnostics),
    onOff(f.canReadDiagnostics),
  );
  if (base.voiceId !== f.voiceId) {
    const voice = (id: string) => (id ? (l.voice?.(id) ?? id) : "Default voice");
    add("voice", "Voice", voice(base.voiceId), voice(f.voiceId));
  }
  add(
    "autonomy",
    "Works without asking",
    base.autonomy ? "Yes, where this server allows it" : "No, it asks",
    f.autonomy ? "Yes, where this server allows it" : "No, it asks",
  );
  return out;
}

/** Every trait id that exists, so a stored draft with a retired id is cleaned. */
export const knownTraits = (ids: unknown): string[] =>
  Array.isArray(ids)
    ? ids.filter((x): x is string => typeof x === "string" && TRAITS.some((t) => t.id === x))
    : [];
