import type { SkillForm, WizardAnswers } from "./form";
import { blankAnswers, blankForm } from "./form";

/**
 * The half-written skill, kept on this device so leaving the screen never loses it. Browser
 * storage can be empty or blocked, so every access is guarded and the editor works without it.
 */

const KEY = "polvo.skillEditor.draft.v1";

export interface StoredDraft {
  form: SkillForm;
  answers: WizardAnswers;
  /** Edit only: `updatedAt` of the skill the draft was started from. A newer skill voids it. */
  baseUpdatedAt: string | null;
  savedAt: number;
}

export const draftKey = (spaceId: string | null, skillId: string | null) =>
  `${KEY}.${spaceId ?? "-"}.${skillId ?? "new"}`;

const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export function readDraft(key: string): StoredDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const o = JSON.parse(raw) as Record<string, unknown>;
    const f = (o.form ?? {}) as Record<string, unknown>;
    const a = (o.answers ?? {}) as Record<string, unknown>;
    const d = blankForm();
    return {
      form: {
        body: str(f.body, d.body),
        name: str(f.name, d.name),
        nameTouched: f.nameTouched === true,
        description: str(f.description, d.description),
        agents: strs(f.agents),
      },
      answers: {
        ...blankAnswers(),
        purpose: str(a.purpose),
        goodResult: str(a.goodResult),
        rules: str(a.rules),
        example: str(a.example),
      },
      baseUpdatedAt: typeof o.baseUpdatedAt === "string" ? o.baseUpdatedAt : null,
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

// ---- did the owner arrive from the agent editor? --------------------------------------------

/** Where "Write a new skill" came from, if it did. */
export interface ReturnTarget {
  path: string;
  /** "a new agent" or the agent's id (the screen looks the name up). */
  agentId: string | null;
}

const AGENT_DRAFT = "polvo.agentEditor.draft.v1";
const FRESH_MS = 3 * 60 * 60 * 1000;

/**
 * The agent editor, when it sends the owner to write a skill, keeps its own draft with a
 * `skillsSeen` list and attaches whatever skill appears meanwhile. That draft is the signal: this
 * reads it (never writes it) to find which agent editor to go back to. Stale ones are ignored.
 */
export function findReturnTarget(spaceId: string | null): ReturnTarget | null {
  try {
    const prefix = `${AGENT_DRAFT}.${spaceId ?? "-"}.`;
    let best: { at: number; target: ReturnTarget } | null = null;
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const o = JSON.parse(window.localStorage.getItem(k) ?? "null") as Record<
        string,
        unknown
      > | null;
      if (!o || !Array.isArray(o.skillsSeen)) continue;
      const at = typeof o.savedAt === "number" ? o.savedAt : 0;
      if (Date.now() - at > FRESH_MS) continue;
      const id = k.slice(prefix.length);
      const target: ReturnTarget =
        id === "new"
          ? { path: "/agents/new", agentId: null }
          : { path: `/agents/${id}/edit`, agentId: id };
      if (!best || at > best.at) best = { at, target };
    }
    return best?.target ?? null;
  } catch {
    return null;
  }
}
