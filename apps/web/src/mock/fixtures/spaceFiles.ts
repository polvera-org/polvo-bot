import {
  FOLDER_LIST_MAX,
  FOLDER_TEXT_MAX_BYTES,
  type FolderEntryDto,
  type FolderFileContent,
} from "@polvo/shared";

import { SPACE } from "./ids";

/*
 * The space's own polvo files in the demo (`docs/plans/folders-tab.plan.mdx`, "The space's own
 * root"): shared knowledge and each agent's memory. In memory, read only. A root is named by its
 * handle, never by an id; the labels come from the mock's agents. No file holds a secret-looking
 * value and no body carries an id.
 */

/** The one former agent's handle: `former-` and 12 hex, as the engine derives it. */
export const FORMER_HANDLE = "former-3a9f0c52b7e1";
/** Spaces that have a former agent's folder. */
export const FORMER_SPACES: ReadonlySet<string> = new Set([SPACE.polvera]);

interface Node {
  bytes: number;
  text?: string;
  binary?: boolean;
}

const enc = new TextEncoder();
const text = (body: string): Node => ({ bytes: enc.encode(body).length, text: body });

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
  };
}

function agentFiles(who: string): Record<string, Node> {
  return {
    "MEMORY.md": text(memoryMd(who)),
    "notes/style.md": text(`# Style\n\nHow ${who} writes.\n`),
    "notes/todo.md": text("# To do\n\n- [ ] Review last week's drafts\n"),
  };
}

function formerFiles(): Record<string, Node> {
  return { "MEMORY.md": text("# Memory\n\nKept from an agent that was removed.\n") };
}

/** The files of one root, keyed by path inside it. */
export function rootFiles(kind: "shared" | "agent" | "former", who: string): Record<string, Node> {
  if (kind === "shared") return sharedFiles();
  if (kind === "former") return formerFiles();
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
    if (!full.startsWith(prefix)) continue;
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
  | { ok: true; bytes: number; content: FolderFileContent }
  | { ok: false; reason: "not_found" | "not_a_file" };

/** One file of a root. */
export function spaceFile(files: Record<string, Node>, sub: string): SpaceFileAnswer {
  const node = files[sub];
  if (!node) {
    const isDir = Object.keys(files).some((p) => p.startsWith(`${sub}/`));
    return { ok: false, reason: isDir ? "not_a_file" : "not_found" };
  }
  if (node.binary) return { ok: true, bytes: node.bytes, content: { kind: "binary" } };
  if (node.bytes > FOLDER_TEXT_MAX_BYTES) {
    return {
      ok: true,
      bytes: node.bytes,
      content: { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES },
    };
  }
  return { ok: true, bytes: node.bytes, content: { kind: "text", text: node.text ?? "" } };
}
