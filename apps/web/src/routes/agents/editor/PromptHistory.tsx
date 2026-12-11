import { ClockCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ClockCounterClockwise";
import { Banner, Button, ConfirmDialog, Icon, Sheet, Skeleton, useToast } from "@polvo/ui";
import type { PromptVersion } from "@polvo/shared";
import { useState } from "react";

import { errorMessage, usePromptVersions, useRollbackPrompt } from "../../../api";
import { LineDiff } from "../../../components/WritingHelp";
import { ago } from "../../../lib/dates";
import { trimmedDiff } from "../../../lib/diff";

const SOURCE: Record<PromptVersion["source"], string> = {
  initial: "First saved version",
  owner: "Edited by you",
  proposal: "Approved proposal",
  rollback: "Restored",
};

/**
 * The saved prompts of an agent, newest first, behind a "History" button: when each was saved, how
 * (your edit, an approved proposal, a restore), the note, and what restoring it would change. A
 * restore adds a new version; nothing is rewritten. `onRestored` gets the text now saved.
 */
export function PromptHistory({
  agentId,
  onRestored,
}: {
  agentId: string;
  onRestored: (instructions: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<PromptVersion | null>(null);
  const { toast } = useToast();
  const versions = usePromptVersions(agentId, open);
  const rollback = useRollbackPrompt();
  const items = versions.data ?? [];
  // What the agent works from now: the newest version.
  const current = items[0];

  const restore = (v: PromptVersion) =>
    rollback.mutate(
      { id: agentId, versionId: v.id },
      {
        onSuccess: (agent) => {
          setPicked(null);
          onRestored(agent.instructions);
          toast({
            title: `Restored version ${v.version}`,
            description: "The agent works from this text from its next run.",
            variant: "success",
          });
        },
        onError: (err) => {
          setPicked(null);
          toast({
            title: errorMessage(err, "Couldn't restore that version. Try again."),
            variant: "danger",
          });
        },
      },
    );

  return (
    <>
      <Button
        size="sm"
        leadingIcon={<Icon icon={ClockCounterClockwiseIcon} />}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        History
      </Button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Instructions history"
        description="Every saved version of what it should know. Restoring one adds it as the newest."
        size="lg"
      >
        {versions.isPending ? (
          <Skeleton />
        ) : versions.isError ? (
          <Banner tone="danger">Couldn't load the history. Close this and try again.</Banner>
        ) : items.length === 0 ? (
          <p className="agent-editor__muted">
            Nothing yet. The first time the instructions change, the text before it is kept here.
          </p>
        ) : (
          <ol className="prompt-history" aria-label="Saved versions">
            {items.map((v) => {
              const isCurrent = v.id === current?.id;
              const diff = isCurrent ? null : trimmedDiff(current?.instructions ?? "", v.instructions);
              return (
                <li key={v.id} className="prompt-history__item">
                  <p className="prompt-history__head">
                    <strong>Version {v.version}</strong>
                    <span>{SOURCE[v.source]}</span>
                    <time dateTime={v.createdAt}>{ago(Date.parse(v.createdAt))}</time>
                    {isCurrent && <span className="prompt-history__now">Current</span>}
                  </p>
                  {v.note && <p className="prompt-history__note">{v.note}</p>}
                  {diff && (
                    <>
                      <LineDiff lines={diff.lines} label={`Version ${v.version} compared with the current text`} />
                      <Button size="sm" onClick={() => setPicked(v)}>
                        Restore this version
                      </Button>
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </Sheet>
      <ConfirmDialog
        open={picked !== null}
        onClose={() => setPicked(null)}
        onConfirm={() => picked && restore(picked)}
        loading={rollback.isPending}
        title={`Restore version ${picked?.version ?? ""}?`}
        description="The agent works from this text from its next run, and what is in the editor is replaced. The text it has now stays in the history."
        confirmLabel="Restore this version"
      />
    </>
  );
}
