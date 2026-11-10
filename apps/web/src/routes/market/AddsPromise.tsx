import { AgentAvatar, Badge, Banner, Button, RowGroup } from "@polvo/ui";
import { Clock, ScrollText } from "lucide-react";

import { useUpdatePlugin, type MarketEntry } from "../../api";
import { addsSummary } from "./lib";

/**
 * The one promise of a listing: exactly what adding it puts in the space. Each item says whether
 * it is new or something you already have. Nothing is added that is not on this list.
 */
export function AddsPromise({
  entry,
  agentSeeds,
  spaceName,
}: {
  entry: MarketEntry;
  /** Seeds for the agents on the list, by catalog id. */
  agentSeeds: Record<string, string>;
  spaceName: string;
}) {
  return (
    <section className="mk-promise" aria-label="What adding it does">
      <RowGroup title={`Adding this puts the following in ${spaceName}`} note={addsSummary(entry)}>
        {entry.adds.map((a) => (
          <div key={a.entryId} className="mk-add">
            <span className="mk-add__mark">
              {a.kind === "agent" ? (
                <AgentAvatar seed={agentSeeds[a.entryId] ?? a.name} size="sm" />
              ) : a.kind === "skill" ? (
                <ScrollText size={20} aria-hidden />
              ) : (
                <Clock size={20} aria-hidden />
              )}
            </span>
            <span className="mk-add__text">
              <span className="mk-add__name">{a.name}</span>
              <span className="mk-add__kind">
                {a.kind === "agent"
                  ? "Agent"
                  : a.kind === "skill"
                    ? "Skill"
                    : "Routine, switched off until you turn it on"}
              </span>
            </span>
            <Badge dot variant={a.inSpace ? "success" : "neutral"}>
              {a.inSpace ? "You already have it" : "New"}
            </Badge>
          </div>
        ))}
      </RowGroup>
      <Needs entry={entry} />
    </section>
  );
}

/**
 * Add-ons this needs first. One that is off has a button right here, so you never leave the page
 * (and lose your place) to switch it on. Say so when switching it on adds the entry by itself.
 */
function Needs({ entry }: { entry: MarketEntry }) {
  const update = useUpdatePlugin();
  return (
    <>
      {entry.needs.map((n) =>
        n.enabled ? (
          <p key={n.pluginId} className="mk-needs-ok">
            Uses the {n.name} add-on, which is switched on.
          </p>
        ) : (
          <Banner
            key={n.pluginId}
            tone="warning"
            title={`Needs ${n.name}, which is switched off`}
            action={
              <Button
                size="sm"
                variant="primary"
                loading={update.isPending}
                onClick={() => update.mutate({ id: n.pluginId, patch: { enabled: true } })}
              >
                Switch on {n.name}
              </Button>
            }
          >
            {n.bringsIt
              ? `${n.name} brings ${entry.name} with it, so switching it on adds it too.`
              : `Switch it on first, then come back to add ${entry.name}. You stay on this page.`}
          </Banner>
        ),
      )}
    </>
  );
}
