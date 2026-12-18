import type { DiffLine } from "@polvo/ui";

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * A file's unified diff as the kit's `Diff` takes it: one block of lines per `@@` hunk, each line
 * with its number in the file before (`oldNo`) and after (`newNo`). What git prints before the first
 * `@@` (`diff --git`, `---`, `+++`) is dropped, and so is `\ No newline at end of file`. Empty when
 * the patch has no hunk.
 */
export function patchHunks(patch: string): DiffLine[][] {
  const hunks: DiffLine[][] = [];
  let hunk: DiffLine[] | null = null;
  let oldNo = 0;
  let newNo = 0;
  const lines = patch.split("\n");
  // A patch ends with a newline: the empty piece after it is no line.
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    const head = HUNK.exec(line);
    if (head) {
      hunk = [];
      hunks.push(hunk);
      oldNo = Number(head[1]);
      newNo = Number(head[2]);
      continue;
    }
    if (hunk === null || line.startsWith("\\")) continue;
    const text = line.slice(1);
    if (line.startsWith("+")) hunk.push({ kind: "added", text, newNo: newNo++ });
    else if (line.startsWith("-")) hunk.push({ kind: "removed", text, oldNo: oldNo++ });
    else hunk.push({ kind: "same", text, oldNo: oldNo++, newNo: newNo++ });
  }
  return hunks.filter((h) => h.length > 0);
}
