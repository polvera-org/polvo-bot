import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { AgentAvatar, Button, EmptyState, Icon, SkeletonList } from "@polvo/ui";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";

import { useMarketEntry } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { agentSeed } from "../../lib/agents";
import { useActiveSpace } from "../../state/useActiveSpace";
import { AddedMoment } from "./AddedMoment";
import { Facts } from "./Facts";
import { blockedBy, catalogPath, idFromSplat, KIND_ONE } from "./lib";
import { RemoveRow, StatePanel } from "./Lifecycle";
import { AddsPromise } from "./AddsPromise";
import { momentFor, useAddEntry, type Moment } from "./useAdd";
import "./market.css";

/** Route `/plugins/catalog/*`: one listing, before you add it (and after). The id is a bundle key, so it is a splat. */
export function MarketEntry() {
  const params = useParams();
  const id = idFromSplat(params["*"]);
  const detail = useMarketEntry(id);
  const { space } = useActiveSpace();
  const navigate = useNavigate();
  const [moment, setMoment] = useState<Moment | null>(null);
  const { add, pending } = useAddEntry((res) => setMoment(momentFor([res])));
  const spaceName = space?.name ?? "this space";

  if (detail.isPending) {
    return (
      <PageScaffold title="Marketplace" back={catalogPath()}>
        <SkeletonList label="Loading the listing" />
      </PageScaffold>
    );
  }
  if (detail.isError || !detail.data) {
    return (
      <PageScaffold title="Marketplace" back={catalogPath()}>
        <EmptyState
          icon={<Icon icon={StorefrontIcon} size={40} weight="regular" />}
          title="That isn't on the shelf"
          description="It may have been renamed, or the link is old."
          action={
            <Button onClick={() => void navigate(catalogPath())}>Back to the marketplace</Button>
          }
        />
      </PageScaffold>
    );
  }

  const entry = detail.data;
  const blocked = blockedBy(entry);
  // Each agent as it is (or will be) in the space: the API resolves the seed the copy is drawn from.
  const agentSeeds: Record<string, string> = {
    ...Object.fromEntries(
      entry.adds.flatMap((a): [string, string][] =>
        a.kind === "agent" && a.avatarSeed ? [[a.entryId, a.avatarSeed]] : [],
      ),
    ),
    ...(entry.content.kind === "automation"
      ? Object.fromEntries(entry.content.agents.map((a) => [a.entryId, a.avatarSeed]))
      : {}),
    ...(entry.kind === "agent" ? { [entry.id]: agentSeed(entry) } : {}),
  };
  const label =
    entry.kind === "agent"
      ? `Add ${entry.name}`
      : entry.kind === "skill"
        ? "Add this skill"
        : "Add this routine";

  return (
    <PageScaffold
      title={entry.name}
      back={catalogPath(entry.kind)}
      subtitle={`Ready-made ${KIND_ONE[entry.kind]}`}
      footer={
        entry.installed ? undefined : (
          <div className="mk-footer">
            {blocked ? <p className="mk-footer__hint">Switch on {blocked} above first.</p> : null}
            <Button
              variant="primary"
              disabled={!!blocked}
              loading={pending === entry.id}
              onClick={() => void add(entry)}
            >
              {label} to {spaceName}
            </Button>
          </div>
        )
      }
    >
      <div className="mk-listing">
        <div className="mk-hero">
          {entry.kind === "agent" ? (
            // The agent in its own look, big enough to meet. It smiles while it is being welcomed.
            <AgentAvatar
              className="mk-hero__face"
              seed={agentSeed(entry)}
              size="xl"
              mood={moment ? "happy" : undefined}
            />
          ) : null}
          <p className="mk-pitch">{entry.pitch}</p>
        </div>
        {moment ? (
          <AddedMoment
            key={moment.key}
            moment={moment}
            faces={entry.kind !== "agent"}
            onDone={() => setMoment(null)}
          />
        ) : null}
        {entry.installed ? (
          <StatePanel entry={entry} spaceName={spaceName} />
        ) : (
          <AddsPromise entry={entry} agentSeeds={agentSeeds} spaceName={spaceName} />
        )}
        <Facts entry={entry} content={entry.content} />
        {entry.installed ? <RemoveRow entry={entry} spaceName={spaceName} /> : null}
      </div>
    </PageScaffold>
  );
}
