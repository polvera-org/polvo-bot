import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import type { CallTaskState } from "@polvo/shared";
import { Icon, StatusPill, type StatusTone } from "@polvo/ui";
import { Link } from "react-router";

import "./call-tasks.css";

const TASK_WORDS: Record<CallTaskState, { label: string; tone: StatusTone }> = {
  running: { label: "Working on it", tone: "working" },
  done: { label: "Done", tone: "done" },
  failed: { label: "Couldn't finish", tone: "failed" },
  stopped: { label: "Stopped", tone: "quiet" },
};

/**
 * The work started in a voice call: a row per piece, its title and its state. With `linkOf` each
 * row opens that work (the helper's work screen); without it the rows are printed only. The chat's
 * call card and a call in the Calls list both draw it.
 */
export function CallTasks({
  tasks,
  linkOf,
}: {
  tasks: readonly { title: string; state: CallTaskState; sessionId: string }[];
  linkOf: ((sessionId: string) => string) | null;
}) {
  if (tasks.length === 0) return null;
  return (
    <ul className="call-tasks" aria-label="Work started in the call">
      {tasks.map((t) => {
        const words = TASK_WORDS[t.state];
        const inside = (
          <>
            <span className="call-tasks__title">{t.title}</span>
            <StatusPill tone={words.tone}>{words.label}</StatusPill>
          </>
        );
        return (
          <li key={t.sessionId} data-testid="call-task" data-state={t.state}>
            {linkOf ? (
              <Link className="call-tasks__row call-tasks__row--link" to={linkOf(t.sessionId)}>
                {inside}
                <Icon icon={ArrowUpRightIcon} size={14} className="call-tasks__go" />
              </Link>
            ) : (
              <span className="call-tasks__row">{inside}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
