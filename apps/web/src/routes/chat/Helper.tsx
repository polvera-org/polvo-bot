import { Button } from "@polvo/ui";
import { useEffect, useState } from "react";

import { HelperRow, type HelperState } from "../../components/HelperRow";
import { useAgentLook, type AgentLook } from "../../lib/agents";
import { markdownToPlain } from "../../lib/plainText";
import { Conversation } from "./Conversation";
import { ChatEnvContext } from "./env";
import { applyRunEvent, lastActionOf, newRunView, type RunView } from "./run";
import { followRun } from "./runFeeds";
import { useWork } from "./useWork";

import "./chat.css";

/**
 * A helper's run while it works, from its feed, for the line its row shows: one feed per run,
 * shared with every other row and opened run that follows it (`followRun`). Nothing is followed for
 * a helper that is done (`runId` null). The call screen reads a hand-off's run with it too.
 */
export function useHelperRun(runId: string | null): RunView | null {
  const [view, setView] = useState<RunView | null>(null);
  useEffect(() => {
    if (!runId) return;
    let now = newRunView(runId);
    return followRun(runId, {
      onEvent: (e) => {
        now = applyRunEvent(now, e);
        setView(now);
      },
      onEnd: () => undefined,
    });
  }, [runId]);
  return view?.runId === runId ? view : null;
}

/** The first line of a helper's summary that has words, as plain words. */
const firstLine = (md: string) => markdownToPlain(md.split("\n").find((l) => l.trim()) ?? "").trim();

/**
 * The line a helper's row shows. Working: its last action so far, in the words the chat uses for a
 * run's steps, else "Working on it…". Done: the first line of its summary, else "Done.". Failed:
 * "Couldn't finish." Stopped: its run ended with no word from it.
 */
export function helperLine(
  state: HelperState,
  summary: string | null,
  run: RunView | null,
  helperName?: (agentId: string) => string,
): string {
  switch (state) {
    case "working":
      return (run ? lastActionOf(run, helperName) : null) ?? "Working on it…";
    case "done":
      return firstLine(summary ?? "") || "Done.";
    case "failed":
      return "Couldn't finish.";
    case "stopped":
      return "Stopped before it finished.";
  }
}

/** The helper's whole run, read-only, as its own screen shows it: the task first, then its work. */
function HelperWork({ threadId, sessionId }: { threadId: string; sessionId: string }) {
  const { detail, rows, env, lost } = useWork(threadId, sessionId);
  if (detail.isPending) return <p className="chat-quiet">Loading…</p>;
  if (detail.isError || !detail.data)
    return (
      <p className="chat-quiet">
        Couldn't load this work.{" "}
        <Button variant="ghost" size="sm" className="chat-plain" onClick={() => void detail.refetch()}>
          Try again
        </Button>
      </p>
    );
  return (
    <ChatEnvContext.Provider value={env}>
      {rows.length === 0 ? (
        <p className="chat-quiet">{env.agent.name} has not started on this yet.</p>
      ) : (
        <Conversation
          rows={rows}
          hasOlder={false}
          loadingOlder={false}
          olderFailed={false}
          onLoadOlder={() => undefined}
          onRemoveQueued={null}
        />
      )}
      {lost ? <p className="chat-quiet">Lost the connection: what you see may be behind.</p> : null}
    </ChatEnvContext.Provider>
  );
}

export interface HelperProps {
  /** The helper. */
  agentId: string;
  childSessionId: string;
  /** The helper's run, followed for its last action while it works. */
  childRunId: string | null;
  state: HelperState;
  summary: string | null;
  /** The thread the work was handed off from: its "Open" and what the open run reads. */
  threadId: string | null;
  className?: string;
  testId?: string;
  /** Where the row is, at the end of its toggle's name (`HelperRow`'s `where`). */
  where?: string;
  /**
   * The row is open or has focus inside (true), or neither any more (false): the call screen keeps
   * such a row in place.
   */
  onHold?: (held: boolean) => void;
}

/**
 * A helper's row: the shared `HelperRow`, its line kept current from the helper's own run while it
 * works, and its whole run (read-only) when opened. Closed by default.
 */
export function Helper({
  agentId,
  childSessionId,
  childRunId,
  state,
  summary,
  threadId,
  className,
  testId,
  where,
  onHold,
}: HelperProps) {
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const lookOf = useAgentLook();
  const look: AgentLook = lookOf(agentId);
  const run = useHelperRun(state === "working" ? childRunId : null);
  const line = helperLine(state, summary, run, (id) => lookOf(id).name);
  const held = open || focused;
  useEffect(() => {
    onHold?.(held);
  }, [held, onHold]);
  useEffect(() => () => onHold?.(false), [onHold]);
  return (
    <HelperRow
      look={look}
      state={state}
      line={line}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      href={threadId ? `/chat/${threadId}/work/${childSessionId}` : null}
      className={className}
      testId={testId}
      where={where}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      {open ? <HelperWork threadId={threadId ?? ""} sessionId={childSessionId} /> : null}
    </HelperRow>
  );
}
