import { checkDelegationSet, type TeamSuggestion } from "@polvo/shared";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { AgentAvatar, Banner, Button, Icon, RowGroup, Sheet } from "@polvo/ui";

import { asLines, names, refusalWords, type Team } from "./model";

/** The suggested lines that are not in place yet. */
export function missingLines(team: Team, suggestion: TeamSuggestion | undefined) {
  return (suggestion?.lines ?? []).filter(
    (l) =>
      team.byId.has(l.fromAgentId) &&
      team.byId.has(l.toAgentId) &&
      !team.has(l.fromAgentId, l.toAgentId),
  );
}

/**
 * "Use the suggested team": shows the catalog's shape for the ready-made agents in this space,
 * agent by agent with the catalog's reason for each helper, before anything changes.
 */
export function SuggestedSheet({
  team,
  suggestion,
  open,
  onClose,
  onApply,
}: {
  team: Team;
  suggestion: TeamSuggestion | undefined;
  open: boolean;
  onClose: () => void;
  onApply: () => void;
}) {
  const lines = (suggestion?.lines ?? []).filter(
    (l) => team.byId.has(l.fromAgentId) && team.byId.has(l.toAgentId),
  );
  const missing = missingLines(team, suggestion);
  const askers = [...new Set(lines.map((l) => l.fromAgentId))].map((id) => team.byId.get(id)!);
  const refusal = checkDelegationSet([...asLines(team.lines), ...asLines(missing)]);
  const blocked = refusal
    ? refusalWords(refusal, (id) => team.byId.get(id)?.name ?? "an agent").full
    : null;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="The suggested team"
      description="How the ready-made agents are meant to work together."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={missing.length === 0 || blocked !== null}
            onClick={onApply}
          >
            Use the suggested team
          </Button>
        </>
      }
    >
      <div className="team-sheet">
        {askers.map((a) => {
          const mine = lines.filter((l) => l.fromAgentId === a.id);
          return (
            <RowGroup
              key={a.id}
              className="team-sheet__group"
              title={`${a.name} can ask ${names(mine.map((l) => team.byId.get(l.toAgentId)!))}`}
            >
              {mine.map((l) => {
                const h = team.byId.get(l.toAgentId)!;
                const there = team.has(l.fromAgentId, l.toAgentId);
                return (
                  <div key={h.id} className="team-suggest-row">
                    <AgentAvatar seed={h.seed} size="md" />
                    <span className="team-suggest-row__text">
                      <span className="team-suggest-row__name">{h.name}</span>
                      <span className="team-suggest-row__why">{l.why}</span>
                    </span>
                    {there ? (
                      <span className="team-suggest-row__there">
                        <Icon icon={CheckIcon} size={14} /> Already set
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </RowGroup>
          );
        })}
        {blocked ? (
          <Banner tone="warning" title="This doesn't fit with what you set up">
            {blocked} Remove that first, then try again.
          </Banner>
        ) : (
          <p className="team-sheet__muted">
            {missing.length === 0
              ? "Your team already works this way."
              : `This adds ${missing.length} ${missing.length === 1 ? "helper" : "helpers"}. What you set up yourself stays, and you can undo it right after.`}
          </p>
        )}
      </div>
    </Sheet>
  );
}
