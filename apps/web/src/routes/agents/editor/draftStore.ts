import type { EditorForm } from "./form";
import { monthlyOf } from "../../settings/shared";
import { blankForm, knownTraits, parseUsd } from "./form";

/**
 * The half-made agent, kept on this device so leaving the screen (to write a skill, to add a
 * workspace, or just by accident) never loses it. Browser storage can be empty or blocked, so
 * every read and write is guarded and the editor works without it.
 */

const KEY = "polvo.agentEditor.draft.v1";

export interface StoredDraft {
  form: EditorForm;
  /** Edit only: `updatedAt` of the agent the draft was started from. A newer agent voids the draft. */
  baseUpdatedAt: string | null;
  /** Skill ids that existed when the owner left to make a new one. New ids after that get attached. */
  skillsSeen: string[] | null;
  savedAt: number;
}

export const draftKey = (spaceId: string | null, agentId: string | null) =>
  `${KEY}.${spaceId ?? "-"}.${agentId ?? "new"}`;

const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);

/** The limit per month; a draft saved before the editor said it per month held it per week. */
function monthlyFromDraft(f: Record<string, unknown>): string {
  if (typeof f.monthlyLimit === "string") return f.monthlyLimit;
  const weekly = typeof f.weeklyLimit === "string" ? parseUsd(f.weeklyLimit) : null;
  return weekly == null ? "" : String(monthlyOf(weekly));
}

/** Anything stored may be stale or hand-edited: take only what has the right shape. */
/**
 * `savedDiagnostics`, `savedCompactAt`: the saved agent's values, for a draft written before the
 * field existed, so restoring it never changes what the owner did not touch.
 */
export function readDraft(
  key: string,
  savedDiagnostics = false,
  savedCompactAt = "",
): StoredDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const o = JSON.parse(raw) as Record<string, unknown>;
    const f = (o.form ?? {}) as Record<string, unknown>;
    const d = blankForm();
    const form: EditorForm = {
      name: str(f.name, d.name),
      job: str(f.job, d.job),
      seed: typeof f.seed === "string" ? f.seed : null,
      traits: knownTraits(f.traits),
      instructions: str(f.instructions, d.instructions),
      skills: strs(f.skills),
      workspaceId: str(f.workspaceId, ""),
      extraWorkspaceIds: strs(f.extraWorkspaceIds),
      harness: str(f.harness, ""),
      model: str(f.model, ""),
      perRunLimit: str(f.perRunLimit, ""),
      monthlyLimit: monthlyFromDraft(f),
      tools: Array.isArray(f.tools) ? strs(f.tools) : d.tools,
      credentialIds: strs(f.credentialIds),
      directChat: typeof f.directChat === "boolean" ? f.directChat : true,
      canLead: typeof f.canLead === "boolean" ? f.canLead : false,
      canReadDiagnostics:
        typeof f.canReadDiagnostics === "boolean" ? f.canReadDiagnostics : savedDiagnostics,
      autonomy: typeof f.autonomy === "boolean" ? f.autonomy : d.autonomy,
      voiceId: str(f.voiceId, ""),
      compactAt: str(f.compactAt, savedCompactAt),
    };
    return {
      form,
      baseUpdatedAt: typeof o.baseUpdatedAt === "string" ? o.baseUpdatedAt : null,
      skillsSeen: Array.isArray(o.skillsSeen) ? strs(o.skillsSeen) : null,
      savedAt: typeof o.savedAt === "number" ? o.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function writeDraft(key: string, draft: Omit<StoredDraft, "savedAt">): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ ...draft, savedAt: Date.now() }));
  } catch {
    /* private window or full: the editor still works, it just cannot restore */
  }
}

export function clearDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* nothing to clear */
  }
}
