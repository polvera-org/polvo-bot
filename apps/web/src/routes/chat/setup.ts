import {
  MAX_PICKED_FOLDERS,
  type HarnessDto,
  type ThreadSettingsInput,
  type ThreadWorkspaceDto,
  type WorkspaceFolderPick,
} from "@polvo/shared";

/**
 * The composer's setup: what the next message thinks with and where it works. The line under the
 * message box says it; its panel stages a change and Apply sends it (`PATCH /threads/:id`). These
 * are the rules, without the screen.
 */

/** One folder of the pick. `baseBranch` null: the folder's own default. */
export type DraftFolder = { workspaceId: string; baseBranch: string | null };

/** What the panel stages. */
export interface SetupDraft {
  /** Null: nothing picked yet (the router picks on the first message). */
  harness: string | null;
  /** Null: Auto, the agent picks per task. */
  model: string | null;
  /** Ordered: `[0]` is where the agent starts (its current directory). Empty: just chat. */
  folders: DraftFolder[];
}

/** The line's three setup parts. */
export interface SetupLine {
  /** "Opus 4.5", or "Codex · Auto". */
  model: string;
  /** The program and the model, for the button's name and tooltip. */
  spokenModel: string;
  /** "polvo-bot +2", or "No folder". */
  folders: string;
  /** How many of the chat's folders are behind their base. */
  behind: number;
  /**
   * Picked folders the chat's program cannot be given (it works in one folder): kept in the pick,
   * not in the runs, so not counted in `folders`.
   */
  unused: number;
}

type Harnesses = readonly Pick<HarnessDto, "id" | "name" | "models" | "extraDirs">[] | undefined;

const programOf = (harnesses: Harnesses, id: string | null) =>
  id ? harnesses?.find((h) => h.id === id) : undefined;

/** "Opus 4.5" for a picked model, "Codex · Auto" for Auto; raw ids when the program is gone. */
export function modelWords(
  harnesses: Harnesses,
  harness: string | null,
  model: string | null,
): { short: string; full: string } {
  const program = programOf(harnesses, harness);
  const programName = program?.name ?? harness;
  if (model === null) {
    const short = programName ? `${programName} · Auto` : "Auto";
    return { short, full: short };
  }
  const name = program?.models.find((m) => m.id === model)?.name ?? model;
  // "Claude Sonnet" already names its program.
  const named = !programName || name.toLowerCase().includes(programName.toLowerCase());
  return { short: name, full: named ? name : `${programName} · ${name}` };
}

/**
 * How many folders the pick may hold: what the program being picked takes (one, or a start folder
 * and four more), else what the server said for the chat.
 */
export function maxFoldersOf(
  ws: Pick<ThreadWorkspaceDto, "maxFolders">,
  harnesses: Harnesses,
  harness: string | null,
): number {
  const extraDirs = programOf(harnesses, harness)?.extraDirs;
  if (extraDirs === undefined) return ws.maxFolders;
  return extraDirs ? MAX_PICKED_FOLDERS : 1;
}

/** The start folder first, then the rest as listed. */
const ordered = <T extends { primary: boolean }>(folders: readonly T[]): T[] => {
  const start = folders.find((f) => f.primary) ?? folders[0];
  return start ? [start, ...folders.filter((f) => f !== start)] : [];
};

/**
 * The line counts the folders the next run works in: once the chat's program is known, only as
 * many as it takes. Before that (the router picks on the first message), every picked folder.
 */
export function setupLineOf(ws: ThreadWorkspaceDto, harnesses: Harnesses): SetupLine {
  const words = modelWords(harnesses, ws.harness, ws.model);
  const all = ordered(ws.folders);
  const max = ws.harness !== null ? maxFoldersOf(ws, harnesses, ws.harness) : Infinity;
  const folders = all.slice(0, max);
  const first = folders[0];
  return {
    model: words.short,
    spokenModel: words.full,
    folders: first ? `${first.name}${folders.length > 1 ? ` +${folders.length - 1}` : ""}` : "No folder",
    behind: folders.filter((f) => (f.behind ?? 0) > 0).length,
    unused: all.length - folders.length,
  };
}

/** The chat's setup as the panel starts from it. A base that is the folder's default is null. */
export function draftOf(ws: ThreadWorkspaceDto): SetupDraft {
  return {
    harness: ws.harness,
    model: ws.model,
    folders: ordered(ws.folders).map((f) => ({
      workspaceId: f.workspaceId,
      baseBranch: f.baseBranch !== null && f.baseBranch !== f.defaultBaseBranch ? f.baseBranch : null,
    })),
  };
}

/**
 * Another program lands on Auto; going back to the chat's own program lands on its model. A
 * program that takes fewer folders (`max`, one for most) keeps the start folder and the first
 * others up to it: the pick never holds a folder the program would not be given.
 */
export function setHarness(
  d: SetupDraft,
  applied: SetupDraft,
  harness: string,
  max = Infinity,
): SetupDraft {
  if (harness === d.harness) return d;
  return {
    ...d,
    harness,
    model: harness === applied.harness ? applied.model : null,
    folders: d.folders.length > max ? d.folders.slice(0, Math.max(1, max)) : d.folders,
  };
}

/** Keep the start folder first and the rest in the list's order. */
function normalise(folders: DraftFolder[], start: string | undefined, order: readonly string[]) {
  const at = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  const head = folders.find((f) => f.workspaceId === start);
  const rest = folders.filter((f) => f !== head).sort((a, b) => at(a.workspaceId) - at(b.workspaceId));
  return head ? [head, ...rest] : rest;
}

/**
 * Tick or untick a folder. Unticking the start folder hands the mark to the first one still
 * ticked in the list's order; ticking past `max` changes nothing.
 */
export function toggleFolder(
  d: SetupDraft,
  id: string,
  order: readonly string[],
  max = Infinity,
): SetupDraft {
  const on = d.folders.some((f) => f.workspaceId === id);
  if (!on && d.folders.length >= max) return d;
  const folders = on
    ? d.folders.filter((f) => f.workspaceId !== id)
    : [...d.folders, { workspaceId: id, baseBranch: null }];
  const start = d.folders[0]?.workspaceId;
  const keep = start !== undefined && start !== id ? start : undefined;
  return { ...d, folders: normalise(folders, keep, order) };
}

/** "Start here": the folder moves to the front. */
export function markStart(d: SetupDraft, id: string): SetupDraft {
  const f = d.folders.find((x) => x.workspaceId === id);
  if (!f || d.folders[0] === f) return d;
  return { ...d, folders: [f, ...d.folders.filter((x) => x !== f)] };
}

/** A folder's base branch; its default again is null. */
export function setBase(d: SetupDraft, id: string, branch: string, defaultBranch: string | null): SetupDraft {
  const baseBranch = branch === defaultBranch ? null : branch;
  return {
    ...d,
    folders: d.folders.map((f) => (f.workspaceId === id ? { ...f, baseBranch } : f)),
  };
}

const sameFolders = (a: readonly DraftFolder[], b: readonly DraftFolder[]) =>
  a.length === b.length &&
  a.every((f, i) => f.workspaceId === b[i]!.workspaceId && f.baseBranch === b[i]!.baseBranch);

export const isDirty = (applied: SetupDraft, d: SetupDraft) =>
  applied.harness !== d.harness || applied.model !== d.model || !sameFolders(applied.folders, d.folders);

/**
 * What Apply sends: only what changed. A model goes with its program; Auto is the program alone
 * (the server reads no model as "the agent picks").
 */
export function pickBody(applied: SetupDraft, d: SetupDraft): ThreadSettingsInput {
  const body: ThreadSettingsInput = {};
  if ((d.harness !== applied.harness || d.model !== applied.model) && d.harness !== null) {
    body.harness = d.harness;
    if (d.model !== null) body.model = d.model;
  }
  if (!sameFolders(applied.folders, d.folders))
    body.folders = d.folders.map(
      (f): WorkspaceFolderPick => ({ workspaceId: f.workspaceId, baseBranch: f.baseBranch }),
    );
  return body;
}

/**
 * The changes that hand the conversation over as a summary, so Apply asks first: another
 * program or model (Auto included), or another start folder. Not before anything was said (nothing to carry over), and
 * not from no folder to one or from one to none.
 */
export function switchesOf(
  applied: SetupDraft,
  d: SetupDraft,
  started: boolean,
): { program: boolean; start: boolean } {
  if (!started) return { program: false, start: false };
  const from = applied.folders[0]?.workspaceId;
  const to = d.folders[0]?.workspaceId;
  return {
    // Another model after the first message opens a new conversation on the server, Auto too.
    program: applied.harness !== null && (d.harness !== applied.harness || d.model !== applied.model),
    start: from !== undefined && to !== undefined && from !== to,
  };
}

/** "on Codex · Auto", "in docs-site", or both: the calm step's and the divider's words. */
export function continueWords(to: { program: string | null; start: string | null }): string {
  return [to.program ? `on ${to.program}` : null, to.start ? `in ${to.start}` : null]
    .filter(Boolean)
    .join(", ");
}
