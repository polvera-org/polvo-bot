import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PackageIcon } from "@phosphor-icons/react/dist/csr/Package";
import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { EmptyState, Icon, Input, RowGroup, SegmentedControl } from "@polvo/ui";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";

import { useMarket, useMarketExtras, type MarketEntry, type MarketKind } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { QueryView } from "../../components/QueryView";
import { Section } from "../../components/Section";
import { useActiveSpace } from "../../state/useActiveSpace";
import { AddedMoment } from "./AddedMoment";
import { DemoStates } from "./DemoStates";
import { EntryMark } from "./EntryMark";
import { EntryRow } from "./EntryRow";
import {
  blockedBy,
  CATALOG_ID,
  KIND_ONE,
  KIND_PLURAL,
  KINDS,
  listingPath,
  matches,
  SEARCH_FROM,
  SHOW_OF,
} from "./lib";
import { Starters } from "./Starters";
import { momentFor, useAddEntry, type Moment } from "./useAdd";
import "./market.css";

const SHOW: Record<string, MarketKind> = Object.fromEntries(KINDS.map((k) => [SHOW_OF[k], k]));

/**
 * The marketplace on the Plugins page, under Installed: a small, curated shelf of ready-made
 * agents, skills and routines. Its own section, with its own loading and empty states.
 */
export function Catalog() {
  const market = useMarket();
  const extras = useMarketExtras();
  const { space } = useActiveSpace();
  const [moment, setMoment] = useState<Moment | null>(null);
  const { add, pending } = useAddEntry((res) => setMoment(momentFor([res])));
  const spaceName = space?.name ?? "this space";

  return (
    <Section
      id={CATALOG_ID}
      title="Marketplace"
      description={`Ready-made teammates, skills and routines. Everything here is free and ships with polvo. Adding one puts your own copy in ${spaceName}, and you can change it however you like.`}
    >
      <QueryView
        query={market}
        label="the marketplace"
        empty={{
          icon: <Icon icon={StorefrontIcon} size={40} weight="regular" />,
          title: "The shelf is empty",
          description: "Nothing is listed right now.",
        }}
      >
        {(list) => (
          <div className="mk-page">
            {moment ? (
              <AddedMoment key={moment.key} moment={moment} onDone={() => setMoment(null)} />
            ) : null}
            <Updates list={list} />
            {extras.data ? (
              <Starters
                entries={list}
                extras={extras.data}
                spaceName={spaceName}
                onMoment={setMoment}
              />
            ) : null}
            <Shelf list={list} pending={pending} onAdd={(e) => void add(e)} />
            <DemoStates />
          </div>
        )}
      </QueryView>
    </Section>
  );
}

/** Things you have that now have a newer version. Only when there are any. */
function Updates({ list }: { list: MarketEntry[] }) {
  const newer = list.filter((e) => e.installed && e.updateAvailable);
  if (newer.length === 0) return null;
  return (
    <RowGroup
      title="A newer version is available"
      note="Nothing changes until you take it. You can keep yours."
    >
      {newer.map((e) => (
        <LinkRow
          key={e.id}
          to={listingPath(e.id)}
          icon={<EntryMark entry={e} />}
          label={e.name}
          description={e.whatChanged ?? e.summary}
          value={e.edited ? "You changed it" : `Version ${e.version}`}
        />
      ))}
    </RowGroup>
  );
}

/** The three groups, one at a time, and a search when a group is long enough to need one. */
function Shelf({
  list,
  pending,
  onAdd,
}: {
  list: MarketEntry[];
  pending: string | null;
  onAdd: (e: MarketEntry) => void;
}) {
  const [params, setParams] = useSearchParams();
  const kind = SHOW[params.get("show") ?? ""] ?? "agent";
  const [query, setQuery] = useState("");

  const inKind = useMemo(() => list.filter((e) => e.kind === kind), [list, kind]);
  // What you can still add comes first; what you have follows, quietly.
  const shown = useMemo(() => {
    const found = inKind.filter((e) => matches(e, query));
    const rank = (e: MarketEntry) => (e.installed ? 2 : blockedBy(e) ? 1 : 0);
    return [...found].sort((a, b) => rank(a) - rank(b));
  }, [inKind, query]);
  const canAdd = inKind.filter((e) => !e.installed && !blockedBy(e)).length;
  const everything = list.every((e) => e.installed || blockedBy(e));

  return (
    <section className="mk-shelf" aria-label="The shelf">
      {everything ? (
        <p className="mk-done">
          <Icon icon={CheckIcon} /> You have everything on this shelf that works right now.
        </p>
      ) : null}
      <SegmentedControl
        aria-label="What to look at"
        value={kind}
        onValueChange={(v) => {
          setQuery("");
          setParams(
            (p) => {
              const next = new URLSearchParams(p);
              next.set("show", SHOW_OF[v as MarketKind]);
              return next;
            },
            { replace: true },
          );
        }}
        options={KINDS.map((k) => ({
          value: k,
          label: KIND_PLURAL[k],
          count: list.filter((e) => e.kind === k).length,
        }))}
      />
      {inKind.length >= SEARCH_FROM ? (
        <Input
          type="search"
          label={`Search ${KIND_PLURAL[kind].toLowerCase()}`}
          placeholder="A name or a word"
          leadingIcon={<Icon icon={MagnifyingGlassIcon} />}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      ) : null}
      {shown.length === 0 ? (
        <EmptyState
          icon={<Icon icon={PackageIcon} size={40} weight="regular" />}
          title={`No ${KIND_ONE[kind]} matches that`}
          description="Try another word."
        />
      ) : (
        <RowGroup
          aria-label={`Ready-made ${KIND_PLURAL[kind].toLowerCase()}`}
          note={
            canAdd === 0 && !query ? `You have every ${KIND_ONE[kind]} on the shelf.` : undefined
          }
        >
          {shown.map((e) => (
            <EntryRow key={e.id} entry={e} adding={pending === e.id} onAdd={onAdd} />
          ))}
        </RowGroup>
      )}
    </section>
  );
}
