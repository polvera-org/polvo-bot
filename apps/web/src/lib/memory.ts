import type { MemoryRefusal } from "../api/memory";

/** Words about an agent's memory, for the chat (a run's change) and the agent's page (its folder). */

const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** "Memory: 2 files changed", and " · undone" once the owner took it back. */
export const memoryLine = (changed: number, undone: boolean): string =>
  `Memory: ${files(changed)} changed${undone ? " · undone" : ""}`;

/** "812 B", "3.4 KB", "1.2 MB": a file's size, the way a file browser says it. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "3 files, 4.1 KB": the folder in one line. */
export const folderTotal = (count: number, bytes: number): string =>
  `${files(count)}, ${formatBytes(bytes)}`;

/** Why an undo was refused, in one or two plain sentences. */
export function refusalWords(r: MemoryRefusal): string {
  switch (r.reason) {
    case "memory_undone":
      return "This change was undone already.";
    case "memory_unchanged":
      return "The memory is already as it was before this run. There is nothing to undo.";
    case "memory_conflict":
      return r.files.length > 0
        ? `The memory changed since in the same places, so this can't be undone cleanly: ${r.files.join(", ")}. Nothing was changed.`
        : "The memory changed since in the same places, so this can't be undone cleanly. Nothing was changed.";
  }
}
