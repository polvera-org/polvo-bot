import { Link } from "react-router";
import type { ChangeProposalDetail } from "@polvo/shared";

import { LineDiff } from "../../components/WritingHelp";
import { canDiff, lineDiff, type DiffLine } from "../../lib/diff";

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

/**
 * The text of SKILL.md as the skill will read after approval: every line, the lines that go
 * marked removed and the lines that come marked added. Nothing is left out; a text too large to
 * diff shows its whole new text.
 */
function bodyLines(before: string | null, after: string): DiffLine[] {
  if (before === null) return wholly(after, "added");
  return canDiff(before, after) ? lineDiff(before, after) : wholly(after, "added");
}

/**
 * What a skill proposal does: a new skill (its whole text), or an edit (the name and description
 * that change, and the whole SKILL.md as a diff), with the agents that use the skill listed first,
 * since they all work from the new text from their next run.
 */
export function SkillProposalDiff({ proposal }: { proposal: Proposal }) {
  const { payload } = proposal;
  const saved = readSaved(proposal.state === "open" ? proposal.current : proposal.beforeSnapshot);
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
        <LineDiff lines={bodyLines(was?.body ?? null, payload.body)} label="SKILL.md" />
      )}
    </div>
  );
}
