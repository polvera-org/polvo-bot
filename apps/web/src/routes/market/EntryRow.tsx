import { Badge, Button } from "@polvo/ui";
import { Link } from "react-router";

import type { MarketEntry } from "../../api";
import { EntryMark } from "./EntryMark";
import { blockedBy, listingPath, STATE_WORDS, stateOf } from "./lib";

/** The one line under the name: what it is for, in the kind's own voice. */
function lineOf(e: MarketEntry): string {
  if (e.kind === "skill") return e.description || e.summary;
  if (e.kind === "automation") return e.trigger ? `${e.trigger.label}. ${e.summary}` : e.summary;
  return e.summary;
}

/**
 * One entry on the shelf. The name is the link to the listing (it stretches over the whole row);
 * "Add" sits above it as its own button, so adding is one tap and reading first is one tap too.
 */
export function EntryRow({
  entry,
  adding,
  onAdd,
}: {
  entry: MarketEntry;
  adding: boolean;
  onAdd: (e: MarketEntry) => void;
}) {
  const state = stateOf(entry);
  const blocked = blockedBy(entry);
  return (
    <div className="mk-row" data-state={state}>
      <EntryMark entry={entry} />
      <div className="mk-row__text">
        <Link to={listingPath(entry.id)} className="mk-row__name">
          {entry.name}
        </Link>
        <span className="mk-row__line">{lineOf(entry)}</span>
      </div>
      <div className="mk-row__end">
        {state === "new" ? (
          <Button
            size="sm"
            loading={adding}
            aria-label={`Add ${entry.name}`}
            onClick={() => onAdd(entry)}
          >
            Add
          </Button>
        ) : state === "blocked" ? (
          <Badge dot>Needs {blocked}</Badge>
        ) : (
          <Badge dot variant={state === "update" ? "warning" : "success"}>
            {STATE_WORDS[state]}
          </Badge>
        )}
      </div>
    </div>
  );
}
