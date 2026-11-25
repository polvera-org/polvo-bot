// Pinned checkouts of content nobody vetted (contract G3(b), design §6.1.7 and §6.2): which files of
// the pinned tree are agent configuration a harness could load as its own, and must be gone from
// the checkout before any run starts. The diff in `.polvo/pr/diff.patch` still carries their changes
// as data.

/** Folders, at any depth, a harness reads as its own settings, skills, hooks, tasks or MCP servers. */
const STRIPPED_DIRS = new Set([".claude", ".cursor", ".polvo", ".gemini", ".windsurf", ".cline", ".vscode", ".codex", ".agents", ".clinerules"]);

/** Files, at any depth, a harness loads as instructions or configuration. */
const STRIPPED_FILES = new Set([
  "claude.md",
  "claude.local.md",
  "agents.md",
  "gemini.md",
  ".mcp.json",
  ".cursorrules",
  ".cursorignore",
  ".windsurfrules",
  ".clinerules",
]);

// Names are compared case-folded: a case-insensitive checkout (macOS, Windows) loads `claude.md` as CLAUDE.md.
const isDir = (name: string) => STRIPPED_DIRS.has(name.toLowerCase());

/** A rough cap on the stripped list kept for one checkout. */
export const MAX_STRIPPED = 5000;

/** Valid fetch refs for a pin: `refs/...`, no `..`, no `@{`, no glob, no trailing lock or slash. */
export const FETCH_REF_RE = /^refs\/(?!.*\.\.)(?!.*@\{)(?!.*\/\/)[A-Za-z0-9._\-/]{1,200}(?<![/.])$/;

/** True for a repository path that is (or is inside) agent configuration stripped from pins. */
export function isStrippedConfigPath(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.slice(0, -1).some(isDir)) return true;
  const last = parts.at(-1) ?? "";
  return STRIPPED_FILES.has(last.toLowerCase()) || isDir(last);
}

/**
 * What to remove from a pinned checkout, given the files of its tree. `roots` are the paths to
 * delete (a stripped folder once, not each file in it); `files` are every tree file that goes.
 */
export function strippedOf(treeFiles: string[]): { roots: string[]; files: string[] } {
  const roots = new Set<string>();
  const files: string[] = [];
  for (const rel of treeFiles) {
    if (!rel || !isStrippedConfigPath(rel)) continue;
    files.push(rel);
    const parts = rel.split("/");
    const dirAt = parts.findIndex((p, i) => i < parts.length - 1 && isDir(p));
    roots.add(dirAt >= 0 ? parts.slice(0, dirAt + 1).join("/") : rel);
  }
  return { roots: [...roots].sort(), files: files.sort() };
}

/** The line the agent is given about what was hidden. */
export function strippedNotice(roots: string[]): string | null {
  if (!roots.length) return null;
  const shown = roots.slice(0, 20).join(", ");
  const more = roots.length > 20 ? ` and ${roots.length - 20} more` : "";
  return `These paths are present in the change but hidden from your folder for safety: ${shown}${more}. See .polvo/pr/diff.patch for their changes.`;
}
