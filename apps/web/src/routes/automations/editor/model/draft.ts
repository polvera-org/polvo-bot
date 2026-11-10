// The editor's working copy, and the draft kept on this device so leaving never loses it. Browser
// storage can be missing or blocked: every access is guarded and the editor works without it.
import type { AutomationDto } from "@polvo/shared";

import type { Graph } from "./graph";

export interface EditorDoc {
  name: string;
  /** False until the owner types a name: the name then follows the first step. */
  nameTouched: boolean;
  description: string;
  /** Millionths of a dollar per day; null = the space's default. */
  dailyCapMicrousd: number | null;
  graph: Graph;
}

export const docFromAutomation = (a: AutomationDto): EditorDoc => ({
  name: a.name,
  nameTouched: true,
  description: a.description,
  dailyCapMicrousd: a.dailyCapMicrousd ?? null,
  graph: { nodes: a.nodes, edges: a.edges },
});

/** The parts that matter for "unsaved changes" (where steps sit does not). */
export function sameDoc(a: EditorDoc, b: EditorDoc): boolean {
  const strip = (d: EditorDoc) =>
    JSON.stringify({
      n: d.name.trim(),
      d: d.description,
      c: d.dailyCapMicrousd,
      g: d.graph.nodes.map(({ position: _p, ...n }) => n),
      e: d.graph.edges.map((e) => [e.source, e.sourcePort ?? "out", e.target]),
    });
  return strip(a) === strip(b);
}

const KEY = "polvo.automationEditor.draft.v1";
export const draftKey = (spaceId: string | null, automationId: string | null) =>
  `${KEY}.${spaceId ?? "-"}.${automationId ?? "new"}`;

export interface StoredDraft {
  doc: EditorDoc;
  /** Edit only: `updatedAt` of the automation the draft started from. A newer one voids it. */
  baseUpdatedAt: string | null;
  savedAt: number;
}

const isGraph = (g: unknown): g is Graph =>
  typeof g === "object" &&
  g !== null &&
  Array.isArray((g as Graph).nodes) &&
  Array.isArray((g as Graph).edges);

export function readDraft(key: string): StoredDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const o = JSON.parse(raw) as Partial<StoredDraft> & { doc?: Partial<EditorDoc> };
    if (!o.doc || !isGraph(o.doc.graph)) return null;
    return {
      doc: {
        name: typeof o.doc.name === "string" ? o.doc.name : "",
        nameTouched: o.doc.nameTouched === true,
        description: typeof o.doc.description === "string" ? o.doc.description : "",
        dailyCapMicrousd:
          typeof o.doc.dailyCapMicrousd === "number" ? o.doc.dailyCapMicrousd : null,
        graph: o.doc.graph,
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
