import { useMemo } from "react";
import { Link } from "react-router";
import type { ChangeProposalDetail } from "@polvo/shared";

import { LineDiff } from "../../components/WritingHelp";
import { trimmedDiff, type DiffLine, type TrimmedDiff } from "../../lib/diff";
import { ProposalTextDiff } from "./ProposalTextDiff";

type Proposal = Extract<ChangeProposalDetail, { kind: "skill" }>;

interface Saved {
  name: string;
  description: string;
  body: string;
}

/** A skill's `{ name, description, body }` as the server saved it (JSON on the wire), or null. */
function readSaved(raw: unknown): Saved | null {
  const s = (raw ?? {}) as Record<string, unknown>;
  return typeof s.name === "string" && typeof s.description === "string" && typeof s.body === "string"
    ? { name: s.name, description: s.description, body: s.body }
    : null;
}

const wholly = (text: string, kind: DiffLine["kind"]): DiffLine[] =>
  text.split("\n").map((line) => ({ kind, text: line }));

/** A one-line field as a diff: the old value removed, the new one added. */
const fieldLines = (before: string, after: string): DiffLine[] => [
  { kind: "removed", text: before },
  { kind: "added", text: after },
];

/** SKILL.md as a diff: every line, the ones that go marked removed and the ones that come added. */
function bodyView(before: string | null, after: string): TrimmedDiff {
  return before === null ? { lines: wholly(after, "added"), tooLarge: false } : trimmedDiff(before, after);
}

function BodyDiff({ before, after }: { before: string | null; after: string }) {
  const view = useMemo(() => bodyView(before, after), [before, after]);
  return (
    <>
      {view.tooLarge && (
        <p className="review-skill__files" role="note">
          Too large to compare line by line: the old text is shown as removed and the new text as added.
        </p>
      )}
      <ProposalTextDiff lines={view.lines} label="SKILL.md" before={before} after={after} />
    </>
  );
}

/**
 * What a skill proposal does: a new skill (its whole text), or an edit (the name and description
 * that change, and SKILL.md as a diff folded around its changes, or formatted), with the agents
 * that use the skill listed first, since they all work from the new text from their next run.
 */
export function SkillProposalDiff({ proposal }: { proposal: Proposal }) {
  const { payload } = proposal;
  // A deleted target has no live text: read what it was from the snapshot taken at proposal time.
  const saved = readSaved(
    proposal.state === "open" && proposal.current !== null ? proposal.current : proposal.beforeSnapshot,
  );
  const was = proposal.targetId !== null ? saved : null;
  const users = proposal.usedBy ?? [];
  return (
    <div className="review-skill">
      <p className="review-skill__head">
        <span className="review-skill__action">{was ? "Edit skill" : "New skill"}</span>
        {proposal.targetId !== null && !proposal.targetMissing ? (
          <Link to={`/skills/${proposal.targetId}`}>{was?.name ?? payload.name}</Link>
        ) : (
          <strong>{payload.name}</strong>
        )}
      </p>
      {was && (
        <section aria-label="Used by" className="review-skill__used">
          <h4 className="review-skill__title">Used by</h4>
          {users.length > 0 ? (
            <ul>
              {users.map((a) => (
                <li key={a.id}>{a.name}</li>
              ))}
            </ul>
          ) : (
            <p>No agent uses it yet.</p>
          )}
        </section>
      )}
      {was && (proposal.supportFiles?.length ?? 0) > 0 && (
        <p className="review-skill__files">
          Support files kept as they are: {proposal.supportFiles!.join(", ")}. A proposal never changes them.
        </p>
      )}
      {was && was.name !== payload.name && (
        <LineDiff lines={fieldLines(was.name, payload.name)} label="Change to the name" />
      )}
      {(was === null || was.description !== payload.description) && (
        <LineDiff
          lines={was ? fieldLines(was.description, payload.description) : wholly(payload.description, "added")}
          label={was ? "Change to the description" : "Description"}
        />
      )}
      {(was === null || was.body !== payload.body) && (
        <BodyDiff before={was?.body ?? null} after={payload.body} />
      )}
    </div>
  );
}
