// The app tools a computer run is not offered (agent's computer design, section 7): it does the
// same work with real `git` and `gh`. Standard runs keep every one. The tool proxy filters
// `tools/list` and refuses a call by these names for a run whose scope has the `box` grant.
import type { RunComputer } from "@polvo/kernel";

/** Hidden from a computer run (design 7): the GitHub plugin's chat tools. */
export const COMPUTER_HIDDEN_TOOLS: ReadonlySet<string> = new Set([
  "github_list_prs",
  "github_comment",
  "github_label",
]);

/** True when `name` is not offered to a run with these grants. Never true without `box`. */
export function hiddenFromComputer(
  computer: RunComputer | null | undefined,
  name: string,
): boolean {
  return computer?.box === true && COMPUTER_HIDDEN_TOOLS.has(name);
}

/** `names` without the ones a computer run is not offered. Unchanged for any other run. */
export function computerToolNames(
  computer: RunComputer | null | undefined,
  names: readonly string[],
): string[] {
  return names.filter((n) => !hiddenFromComputer(computer, n));
}

/**
 * What a computer run is told when it calls a hidden tool by name anyway. `repository`: the run
 * works in a git checkout (#650); without one it has nothing of its own to push, so only gh is named.
 */
export function hiddenToolMessage(repository: boolean): string {
  return repository
    ? "This tool is not offered on your computer. Use git and gh in your shell instead: git status, git push, gh pr create, gh pr list, gh pr comment, gh pr edit --add-label."
    : "This tool is not offered on your computer. Use gh in your shell instead: gh pr list, gh pr comment, gh pr edit --add-label.";
}
