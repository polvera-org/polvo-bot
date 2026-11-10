import { AgentAvatar, Button, IconButton, useToast } from "@polvo/ui";
import { Check, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { useUndoMarketInstall } from "../../api";
import { useSayHello, type Moment } from "./useAdd";

/** How long "Undo" stays. Long enough to read the line, short enough to mean it. */
export const UNDO_MS = 8000;

/**
 * The small moment after adding: the new octopuses look pleased, one line says what happened,
 * the obvious next step is a button, and for a few seconds "Undo" takes it all back. It stays
 * (without Undo) until dismissed, so it is still there when you come back from the next step.
 */
export function AddedMoment({
  moment,
  onDone,
  undoMs = UNDO_MS,
}: {
  moment: Moment;
  onDone: () => void;
  undoMs?: number;
}) {
  const navigate = useNavigate();
  const hello = useSayHello();
  const undo = useUndoMarketInstall();
  const { toast } = useToast();
  const [canUndo, setCanUndo] = useState(true);

  // The parent keys this component by `moment.key`, so every new moment starts with Undo.
  useEffect(() => {
    const t = window.setTimeout(() => setCanUndo(false), undoMs);
    return () => window.clearTimeout(t);
  }, [undoMs]);

  async function takeBack() {
    try {
      for (const u of moment.undo) await undo.mutateAsync({ id: u.entryId, ids: u.ids });
      toast({ title: "Taken back. Nothing was kept.", variant: "info" });
      onDone();
    } catch {
      toast({ title: "Couldn't take that back. Try again.", variant: "danger" });
    }
  }

  const next = moment.next;
  return (
    <section className="mk-moment" role="status" aria-label="Added">
      <div className="mk-moment__who" aria-hidden={moment.agents.length === 0 ? true : undefined}>
        {moment.agents.length > 0 ? (
          moment.agents
            .slice(0, 4)
            .map((a) => (
              <AgentAvatar
                key={a.seed}
                seed={a.seed}
                name={a.name}
                size="lg"
                mood="happy"
                animated
              />
            ))
        ) : (
          <span className="mk-moment__tick">
            <Check size={22} aria-hidden />
          </span>
        )}
      </div>
      <div className="mk-moment__text">
        <p className="mk-moment__title">{moment.title}</p>
        {moment.line ? <p className="mk-moment__line">{moment.line}</p> : null}
        <div className="mk-moment__actions">
          {next ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                if (next.helloTo) void hello(next.helloTo);
                else if (next.to) void navigate(next.to);
              }}
            >
              {next.label}
            </Button>
          ) : null}
          {canUndo ? (
            <Button
              size="sm"
              variant="ghost"
              loading={undo.isPending}
              onClick={() => void takeBack()}
            >
              Undo
            </Button>
          ) : null}
        </div>
      </div>
      <IconButton
        className="mk-moment__close"
        size="sm"
        icon={<X />}
        aria-label="Dismiss"
        onClick={onDone}
      />
    </section>
  );
}
