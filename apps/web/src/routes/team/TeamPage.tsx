import { AgentAvatar, Button, IconButton, ListGroup, ListRow, Select, useToast } from "@polvo/ui";
import { ArrowRight, Network, Trash2 } from "lucide-react";
import { useState } from "react";

import { ApiError, useAgents, useCreateEdge, useDeleteEdge, useEdges } from "../../api";
import { QueryView } from "../../components/QueryView";
import { agentSeed, useAgentLook } from "../../lib/agents";
import { PageScaffold } from "../../components/PageScaffold";

/**
 * Route `/team`: who may delegate to whom. Each edge lets one agent hand work to another through
 * the host; without an edge, delegation is refused.
 */
export function TeamPage() {
  const edges = useEdges();
  const agents = useAgents().data ?? [];
  const lookOf = useAgentLook();
  const create = useCreateEdge();
  const remove = useDeleteEdge();
  const toast = useToast();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const options = agents.map((a) => ({
    value: a.id,
    label: a.name,
    icon: <AgentAvatar seed={agentSeed(a)} size="xs" />,
  }));

  function add() {
    if (!from || !to) return;
    create.mutate(
      { fromAgentId: from, toAgentId: to },
      {
        onSuccess: () => setTo(""),
        onError: (err) =>
          toast.toast({
            title: err instanceof ApiError ? err.message : "Couldn't add the edge.",
            variant: "danger",
          }),
      },
    );
  }

  return (
    <PageScaffold
      title="Who can ask whom"
      back="/settings"
      description="An agent may hand part of its work to another agent, but only if you allow it here."
    >
      <div className="inline-form">
        <Select
          label="From"
          placeholder="Agent"
          options={options}
          value={from}
          onChange={setFrom}
        />
        <Select
          label="May ask"
          placeholder="Agent"
          options={options.filter((o) => o.value !== from)}
          value={to}
          onChange={setTo}
        />
        <Button
          className="inline-form__action"
          variant="primary"
          disabled={!from || !to}
          loading={create.isPending}
          onClick={add}
        >
          Add
        </Button>
      </div>
      <QueryView
        query={edges}
        label="delegation edges"
        empty={{
          icon: <Network />,
          title: "Nobody delegates yet",
          description: "Add an edge to let one agent ask another for help.",
        }}
      >
        {(list) => {
          const byFrom = new Map<string, typeof list>();
          for (const e of list)
            byFrom.set(e.fromAgentId, [...(byFrom.get(e.fromAgentId) ?? []), e]);
          return [...byFrom].map(([fromId, rows]) => {
            const fromLook = lookOf(fromId);
            return (
              <ListGroup key={fromId} title={`${fromLook.name} may ask`} sticky={false}>
                {rows.map((e) => {
                  const toLook = lookOf(e.toAgentId);
                  return (
                    <ListRow
                      key={e.id}
                      title={toLook.name}
                      leading={<AgentAvatar seed={toLook.seed} size="sm" />}
                      subtitle={
                        <>
                          {fromLook.name} <ArrowRight size={12} aria-hidden /> {toLook.name}
                        </>
                      }
                      trailing={
                        <IconButton
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 />}
                          aria-label={`Remove ${fromLook.name} → ${toLook.name}`}
                          onClick={() => remove.mutate(e.id)}
                        />
                      }
                    />
                  );
                })}
              </ListGroup>
            );
          });
        }}
      </QueryView>
    </PageScaffold>
  );
}
