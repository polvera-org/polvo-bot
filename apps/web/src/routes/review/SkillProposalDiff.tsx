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

interface BodyView {
  lines: DiffLine[];
  /** True when the text was too large to compare line by line: old text removed, new text added. */
  tooLarge: boolean;
}

/**
 * The text of SKILL.md as the skill will read after approval: every line, the lines that go
 * marked removed and the lines that come marked added. The lines both versions share at the top
 * and bottom are set aside first, so a local edit to a long text still diffs. If what is left in
 * the middle is too large to compare, the old middle shows as removed and the new as added: an
 * edit never shows as only added.
 */
function bodyView(before: string | null, after: string): BodyView {
  if (before === null) return { lines: wholly(after, "added"), tooLarge: false };
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midBefore = a.slice(head, a.length - tail).join("\n");
  const midAfter = b.slice(head, b.length - tail).join("\n");
  const hasBefore = a.length - tail > head;
  const hasAfter = b.length - tail > head;
  // A pure insertion or deletion needs no comparison.
  const fits = !hasBefore || !hasAfter || canDiff(midBefore, midAfter);
  const middle: DiffLine[] =
    hasBefore && hasAfter && fits
      ? lineDiff(midBefore, midAfter)
      : [
          ...(hasBefore ? wholly(midBefore, "removed") : []),
          ...(hasAfter ? wholly(midAfter, "added") : []),
        ];
  return {
    lines: [
      ...a.slice(0, head).map((text): DiffLine => ({ kind: "same", text })),
      ...middle,
      ...a.slice(a.length - tail).map((text): DiffLine => ({ kind: "same", text })),
    ],
    tooLarge: !fits,
  };
}

function BodyDiff({ view }: { view: BodyView }) {
  return (
    <>
      {view.tooLarge && (
        <p className="review-skill__files" role="note">
          Too large to compare line by line: the old text is shown as removed and the new text as added.
        </p>
      )}
      <LineDiff lines={view.lines} label="SKILL.md" />
    </>
  );
}

/**
 * What a skill proposal does: a new skill (its whole text), or an edit (the name and description
 * that change, and the whole SKILL.md as a diff), with the agents that use the skill listed first,
 * since they all work from the new text from their next run.
 */
export function SkillProposalDiff({ proposal }: { proposal: Proposal }) {
  const { payload } = proposal;
  // A deleted target has no live text: read what it was from the snapshot taken at proposal time.
  const saved = readSaved(
    proposal.state === "open" && proposal.current !== null ? proposal.current : proposal.beforeSnapshot,
  );
  const was = proposal.targetId !== null ? saved : null;
  const users = proposal.usedBy ?? [];
  const body = bodyView(was?.body ?? null, payload.body);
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
        <BodyDiff view={body} />
      )}
    </div>
  );
}
