import { ArrowDownIcon } from "@phosphor-icons/react/dist/csr/ArrowDown";
import { ArrowUpIcon } from "@phosphor-icons/react/dist/csr/ArrowUp";
import { DotIcon } from "@phosphor-icons/react/dist/csr/Dot";
import type { FolderGitStatus } from "@polvo/shared";

import "./git-mark.css";

const LETTER: Record<FolderGitStatus, string | null> = {
  modified: "M",
  added: "A",
  deleted: "D",
  untracked: "U",
  conflicted: "C",
  ignored: null,
};

const WORDS: Record<FolderGitStatus, string> = {
  modified: "modified, not committed",
  added: "new, not committed",
  deleted: "deleted, not committed",
  untracked: "new, not tracked by git",
  conflicted: "has a merge conflict",
  ignored: "ignored by git",
};

/** Words for a row name or a title: "modified, not committed". Empty for no status. */
export function statusWords(status: FolderGitStatus | null | undefined): string {
  return status ? WORDS[status] : "";
}

/**
 * One letter in a small mono box. Decoration only (aria-hidden): the row says the same in words
 * through `statusWords`. Nothing for ignored or no status.
 */
export function GitMark({ status }: { status: FolderGitStatus | null | undefined }) {
  const letter = status ? LETTER[status] : null;
  if (!status || !letter) return null;
  return (
    <span className={`git-mark git-mark--${status}`} aria-hidden="true" title={statusWords(status)}>
      {letter}
    </span>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 commits not pushed, 1 to pull", "Up to date with origin/main", "No upstream". */
export function aheadBehindWords(a: {
  ahead: number | null;
  behind: number | null;
  upstream: string | null;
}): string {
  if (!a.upstream) return "No upstream";
  const ahead = a.ahead ?? 0;
  const behind = a.behind ?? 0;
  if (ahead === 0 && behind === 0) return `Up to date with ${a.upstream}`;
  const parts: string[] = [];
  if (ahead > 0) parts.push(`${plural(ahead, "commit", "commits")} not pushed`);
  if (behind > 0) parts.push(`${behind} to pull`);
  return parts.join(", ");
}

/** ArrowUp n / ArrowDown n for the folder root row; nothing drawn at zero, words always on. */
export function AheadBehind(props: {
  ahead: number | null;
  behind: number | null;
  upstream: string | null;
}) {
  const words = aheadBehindWords(props);
  const ahead = props.ahead ?? 0;
  const behind = props.behind ?? 0;
  const show = props.upstream !== null;
  return (
    <span className="ahead-behind" title={words}>
      <span className="polvo-sr-only">{words}</span>
      {show && ahead > 0 ? (
        <span className="ahead-behind__n ahead-behind__n--ahead" aria-hidden="true">
          <ArrowUpIcon size={12} weight="bold" />
          {ahead}
        </span>
      ) : null}
      {show && behind > 0 ? (
        <span className="ahead-behind__n" aria-hidden="true">
          <ArrowDownIcon size={12} weight="bold" />
          {behind}
        </span>
      ) : null}
    </span>
  );
}

/** "3 changes inside" as a dot and a count; nothing for none. */
export function changesInsideWords(n: number): string {
  return `${plural(n, "change", "changes")} inside`;
}

export function ChangesCount({ n }: { n: number }) {
  if (n <= 0) return null;
  const words = changesInsideWords(n);
  return (
    <span className="changes-count" title={words}>
      <span className="polvo-sr-only">{words}</span>
      <span aria-hidden="true" className="changes-count__visual">
        <DotIcon size={14} weight="fill" />
        {n}
      </span>
    </span>
  );
}
