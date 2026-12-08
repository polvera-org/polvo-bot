import { AgentAvatar, Button, Checkbox, RowGroup } from "@polvo/ui";
import { useMemo, useState } from "react";
import { Link } from "react-router";

import { useApplyMarketTeam, type MarketEntry, type MarketExtras } from "../../api";
import { agentSeed } from "../../lib/agents";
import { blockedBy, listingPath, sentence } from "./lib";
import { momentFor, useAddEntry, type Moment } from "./useAdd";

/** "Ori can hand work to Iza and Mila." "Ori can hand work to Iza. Pixel can hand work to Pena." */
export function teamSentence(
  lines: readonly { from: string; to: string }[],
  nameOf: (id: string) => string,
): string {
  const froms = [...new Set(lines.map((l) => l.from))];
  return froms
    .map(
      (f) =>
        `${nameOf(f)} can hand work to ${sentence(lines.filter((l) => l.from === f).map((l) => nameOf(l.to)))}.`,
    )
    .join(" ");
}

/**
 * "Good first teammates": the catalog's starter picks. Pick any number and add them together. If
 * the catalog suggests who may hand work to whom among them, one unticked box offers it. Nothing
 * is applied that the owner did not tick.
 */
export function Starters({
  entries,
  extras,
  spaceName,
  onMoment,
}: {
  entries: MarketEntry[];
  extras: MarketExtras;
  spaceName: string;
  onMoment: (m: Moment) => void;
}) {
  const { add } = useAddEntry();
  const team = useApplyMarketTeam();
  const [picked, setPicked] = useState<string[]>([]);
  const [withTeam, setWithTeam] = useState(false);
  const [busy, setBusy] = useState(false);

  const picks = extras.starters.flatMap((s) => {
    const entry = entries.find((e) => e.id === s.entryId);
    return entry ? [{ ...s, entry }] : [];
  });
  const open = picks.filter((p) => !p.entry.installed && !blockedBy(p.entry));
  const nameOf = (id: string) => entries.find((e) => e.id === id)?.name ?? id;

  // Lines worth offering: both ends will be on the team, and at least one end is new.
  const lines = useMemo(() => {
    const have = new Set(entries.filter((e) => e.kind === "agent" && e.installed).map((e) => e.id));
    const will = new Set([...have, ...picked]);
    return extras.team.filter(
      (l) =>
        will.has(l.from) && will.has(l.to) && (picked.includes(l.from) || picked.includes(l.to)),
    );
  }, [entries, extras.team, picked]);

  if (open.length === 0) return null;

  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  async function addPicked() {
    setBusy(true);
    const results = [];
    const done: string[] = [];
    for (const id of picked) {
      const entry = entries.find((e) => e.id === id);
      if (!entry) continue;
      const res = await add(entry);
      if (!res) break;
      results.push(res);
      done.push(id);
    }
    let linked = 0;
    if (results.length > 0 && withTeam && lines.length > 0) {
      try {
        const all = [
          ...new Set([
            ...entries.filter((e) => e.kind === "agent" && e.installed).map((e) => e.id),
            ...done,
          ]),
        ];
        linked = (await team.mutateAsync(all)).added;
      } catch {
        /* they were added; the team lines can be made in Team */
      }
    }
    setBusy(false);
    setPicked((p) => p.filter((x) => !done.includes(x)));
    if (results.length > 0) {
      setWithTeam(false);
      onMoment(momentFor(results, { team: linked }));
    }
  }

  const n = picked.length;
  return (
    <RowGroup
      title="Good first teammates"
      note={`Pick the ones you want and add them together. They become your own copies in ${spaceName}.`}
    >
      {open.map((p) => (
        <div key={p.entryId} className="mk-pick">
          <Checkbox
            shape="circle"
            checked={picked.includes(p.entryId)}
            onChange={() => toggle(p.entryId)}
            label={
              <span className="mk-pick__body">
                {/* each in its own look; the ones you picked look pleased */}
                <AgentAvatar
                  seed={agentSeed(p.entry)}
                  size={44}
                  mood={picked.includes(p.entryId) ? "happy" : undefined}
                />
                <span className="mk-pick__text">
                  <span className="mk-pick__name">{p.entry.name}</span>
                  <span className="mk-pick__line">{p.blurb}</span>
                </span>
              </span>
            }
          />
          <Link
            to={listingPath(p.entryId)}
            className="polvo-link mk-pick__more"
            aria-label={`About ${p.entry.name}`}
          >
            About
          </Link>
        </div>
      ))}
      {lines.length > 0 ? (
        <div className="mk-pick mk-pick--team">
          <Checkbox
            checked={withTeam}
            onChange={(e) => setWithTeam(e.target.checked)}
            label="Let them hand work to each other"
            hint={`${teamSentence(lines, nameOf)} You can change this later in Team.`}
          />
        </div>
      ) : null}
      <div className="mk-pick mk-pick--foot">
        <Button
          variant="primary"
          disabled={n === 0}
          loading={busy}
          onClick={() => void addPicked()}
        >
          {n === 0 ? "Pick who to add" : n === 1 ? "Add 1 teammate" : `Add ${n} teammates`}
        </Button>
      </div>
    </RowGroup>
  );
}
