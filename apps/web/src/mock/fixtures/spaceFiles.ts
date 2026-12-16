import {
  FOLDER_LIST_MAX,
  FOLDER_TEXT_MAX_BYTES,
  type FolderEntryDto,
  type FolderFileContent,
  type SpaceFilesMemoryCut,
  type SpaceFilesReadOnlyReason,
} from "@polvo/shared";

import { PREVIEW_HTML } from "./previews";

/*
 * The space's own polvo files in the demo (`docs/plans/folders-tab.plan.mdx`, "The space's own
 * root"): shared knowledge and each agent's memory. These are the seed; edits and deletes are
 * kept by the domain (`domains/spaceFiles.ts`) on top of them. A root is named by its handle, never
 * by an id; the labels come from the mock's agents. No file holds a secret-looking value and no
 * body carries an id.
 */

export interface Node {
  bytes: number;
  text?: string;
  binary?: boolean;
  /** The shown text had a value masked (`[redacted]`): readable, not editable. */
  redacted?: boolean;
  /**
   * A dot-name or protected path the API's walk skips: never listed or read, and it keeps its
   * folder from being deleted (`has_hidden`).
   */
  hidden?: boolean;
}

const enc = new TextEncoder();
export const textNode = (body: string): Node => ({ bytes: enc.encode(body).length, text: body });
const text = textNode;

const memoryMd = (who: string): string =>
  `# Memory\n\nWhat ${who} keeps between runs.\n\n- Prefers short answers\n- Checks the style guide first\n- Asks before deleting anything\n\n| Topic | Where |\n| --- | --- |\n| Style | notes/style.md |\n| Open work | notes/todo.md |\n`;

function sharedFiles(): Record<string, Node> {
  return {
    "INDEX.md": text(
      "# Shared knowledge\n\nWhat every agent in this space can read.\n\n- [House style](notes/house-style.md)\n- [Glossary](notes/glossary.md)\n",
    ),
    "notes/house-style.md": text("# House style\n\nPlain words. Short sentences. No jargon.\n"),
    "notes/glossary.md": text("# Glossary\n\n**Space**: a team's shared room.\n"),
    "notes/scan.pdf": { bytes: 48_213, binary: true },
    "notes/accounts.md": {
      ...text(
        "# Accounts\n\nThe shop's payment account.\n\n- Provider: card processor\n- Key: [redacted]\n",
      ),
      redacted: true,
    },
    "archive/old-plan.md": text("# Old plan\n\nKept for reference.\n"),
    "notes/isolation-check.html": text(PREVIEW_HTML),
    "archive/.sync": { ...text("synced\n"), hidden: true },
  };
}

/**
 * A memory that grew past what loads into a conversation (more than 500 lines), so the demo shows
 * the warning on it.
 */
const longMemoryMd = (who: string): string => {
  const topics = ["sources", "pricing", "competitors", "readers", "search terms", "formats"];
  const log = Array.from(
    { length: 560 },
    (_, i) =>
      `- Week ${Math.floor(i / 7) + 1}, note ${(i % 7) + 1}: checked ${topics[i % topics.length]}`,
  ).join("\n");
  return `${memoryMd(who)}\n## Findings\n\n${log}\n`;
};

/** The agent whose seed `MEMORY.md` is past the cut (`longMemoryMd`). */
const LONG_MEMORY_AGENT = "Researcher";

function agentFiles(who: string): Record<string, Node> {
  return {
    "MEMORY.md": text(who === LONG_MEMORY_AGENT ? longMemoryMd(who) : memoryMd(who)),
    "notes/style.md": text(`# Style\n\nHow ${who} writes.\n`),
    "notes/todo.md": text("# To do\n\n- [ ] Review last week's drafts\n"),
  };
}

/** The seed files of one root, keyed by path inside it. */
export function rootFiles(kind: "shared" | "agent", who: string): Record<string, Node> {
  if (kind === "shared") return sharedFiles();
  return agentFiles(who);
}

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type SpaceTreeAnswer =
  | { ok: true; entries: FolderEntryDto[]; total: number; truncated: boolean }
  | { ok: false; reason: "not_found" | "not_a_folder" };

/** One folder of a root's files: folders first, then each by name. `sub` "" is the root. */
export function spaceTree(
  files: Record<string, Node>,
  handle: string,
  sub: string,
): SpaceTreeAnswer {
  if (sub !== "" && files[sub]) return { ok: false, reason: "not_a_folder" };
  const prefix = sub === "" ? "" : `${sub}/`;
  const found = new Map<string, FolderEntryDto>();
  for (const [full, node] of Object.entries(files)) {
    if (node.hidden || !full.startsWith(prefix)) continue;
    const rest = full.slice(prefix.length);
    const slash = rest.indexOf("/");
    const name = slash === -1 ? rest : rest.slice(0, slash);
    const path = sub === "" ? `${handle}/${name}` : `${handle}/${prefix}${name}`;
    found.set(
      name,
      slash === -1
        ? { name, path, kind: "file", bytes: node.bytes, sensitive: false }
        : { name, path, kind: "folder", bytes: null, sensitive: false },
    );
  }
  if (found.size === 0 && sub !== "") return { ok: false, reason: "not_found" };
  const sorted = [...found.values()].sort((a, b) => {
    const fa = a.kind === "folder" ? 0 : 1;
    const fb = b.kind === "folder" ? 0 : 1;
    return fa - fb || byCodePoint(a.name, b.name);
  });
  return {
    ok: true,
    entries: sorted.slice(0, FOLDER_LIST_MAX),
    total: sorted.length,
    truncated: sorted.length > FOLDER_LIST_MAX,
  };
}

export type SpaceFileAnswer =
  | {
      ok: true;
      bytes: number;
      content: FolderFileContent;
      editable: boolean;
      /** Why it is not editable, as the API says it; absent when it is. */
      readOnlyReason?: SpaceFilesReadOnlyReason;
    }
  | { ok: false; reason: "not_found" | "not_a_file" };

/** One file of a root. A text file with a carriage return is read only, as the API's (CRLF). */
export function spaceFile(files: Record<string, Node>, sub: string): SpaceFileAnswer {
  const node = files[sub];
  if (!node || node.hidden) {
    const isDir = Object.keys(files).some((p) => p.startsWith(`${sub}/`));
    return { ok: false, reason: isDir ? "not_a_file" : "not_found" };
  }
  if (node.binary) {
    return {
      ok: true,
      bytes: node.bytes,
      content: { kind: "binary" },
      editable: false,
      readOnlyReason: "binary",
    };
  }
  if (node.bytes > FOLDER_TEXT_MAX_BYTES) {
    return {
      ok: true,
      bytes: node.bytes,
      content: { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES },
      editable: false,
      readOnlyReason: "too_large",
    };
  }
  const body = node.text ?? "";
  const readOnlyReason = node.redacted ? "redacted" : body.includes("\r") ? "line_endings" : null;
  return {
    ok: true,
    bytes: node.bytes,
    content: { kind: "text", text: body },
    editable: readOnlyReason === null,
    ...(readOnlyReason ? { readOnlyReason } : {}),
  };
}

/** What of an agent's `MEMORY.md` loads into a conversation, as `@polvo/workspaces`' memory-index.ts. */
const MEMORY_INDEX_MAX_LINES = 500;
const MEMORY_INDEX_MAX_BYTES = 70 * 1024;

/**
 * Where an agent's `MEMORY.md` is cut when it loads, as the engine's `memoryIndexCut`: the first
 * 500 lines or the last whole line within 70 KB, whichever is first. Null when it loads whole.
 */
export function memoryCutOf(body: string): SpaceFilesMemoryCut | null {
  const buf = enc.encode(body);
  const limit = Math.min(buf.length, MEMORY_INDEX_MAX_BYTES);
  let lines = 0;
  let lastNl = -1;
  let cut = -1;
  for (let i = buf.indexOf(10); i !== -1 && i < limit; i = buf.indexOf(10, i + 1)) {
    lastNl = i;
    if (++lines === MEMORY_INDEX_MAX_LINES) {
      cut = i + 1;
      break;
    }
  }
  if (cut === -1) {
    if (buf.length <= MEMORY_INDEX_MAX_BYTES) return null;
    // one line longer than the cap loads cut inside it: no whole line
    cut = lastNl + 1;
  }
  if (cut >= buf.length) return null;
  let totalLines = 0;
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) totalLines++;
  if (buf[buf.length - 1] !== 10) totalLines++;
  return {
    maxLines: MEMORY_INDEX_MAX_LINES,
    maxBytes: MEMORY_INDEX_MAX_BYTES,
    by: lines === MEMORY_INDEX_MAX_LINES ? "lines" : "bytes",
    loadedLines: lines,
    totalLines,
    totalBytes: buf.length,
  };
}
