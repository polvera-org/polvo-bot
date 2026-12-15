import { CpuIcon } from "@phosphor-icons/react/dist/csr/Cpu";
import { HashIcon } from "@phosphor-icons/react/dist/csr/Hash";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { WrenchIcon } from "@phosphor-icons/react/dist/csr/Wrench";
import { Badge, Icon, NavRow, RowGroup } from "@polvo/ui";

import { useAutomations, useMarket, type MarketEntry, type Plugin } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { EntryMark } from "../market/EntryMark";
import { listingPath } from "../market/lib";

const KIND_WORD = { agent: "Agent", skill: "Skill", automation: "Automation" } as const;
const KIND_PATH = { agent: "/agents", skill: "/skills", automation: "/automations" } as const;

/** "What it brought with it": the tools, steps, places and ready-made things, in plain words. */
export function Brought({ plugin }: { plugin: Plugin }) {
  const market = useMarket();
  const automations = useAutomations();
  const c = plugin.contributes;
  const on = plugin.state.enabled;
  const entries = c.bundles
    .map((id) => market.data?.find((e) => e.id === id))
    .filter((e): e is MarketEntry => Boolean(e));

  const programs = c.harnesses;
  const nothing =
    programs.length +
      c.tools.length +
      c.automationNodes.length +
      c.channels.length +
      entries.length ===
    0;
  if (nothing) return null;

  return (
    <div className="plugin__brought">
      {programs.length > 0 ? (
        <RowGroup title="A program to think with" headingLevel={3}>
          {programs.map((h) => (
            <NavRow
              key={h.id}
              icon={<Icon icon={CpuIcon} />}
              label={h.name}
              description={`Models: ${h.models.map((m) => m.name.replace(/^Claude /, "")).join(", ")}. ${
                h.reportsCost
                  ? "Reports exactly what each run costs."
                  : "Does not report what a run costs, so budgets for it are estimates."
              }`}
            />
          ))}
        </RowGroup>
      ) : null}

      {c.channels.length > 0 ? (
        <RowGroup title="A place to talk" headingLevel={3}>
          {c.channels.map((ch) => (
            <NavRow
              key={ch.id}
              icon={<Icon icon={HashIcon} />}
              label={ch.name}
              description="Message your agents here. Conversations show up in your chats too."
            />
          ))}
        </RowGroup>
      ) : null}

      {c.tools.length > 0 ? (
        <RowGroup
          title="Tools you can give an agent"
          headingLevel={3}
          note="Give them to an agent when you edit it."
        >
          {c.tools.map((t) => (
            <NavRow
              key={t.name}
              icon={<Icon icon={WrenchIcon} />}
              label={t.label}
              description={t.description}
            />
          ))}
        </RowGroup>
      ) : null}

      {c.automationNodes.length > 0 ? (
        <RowGroup
          title="Steps for automations"
          headingLevel={3}
          note="They show up when you build an automation."
        >
          {c.automationNodes.map((n) => (
            <NavRow
              key={n.type}
              icon={<Icon icon={LightningIcon} />}
              label={n.label}
              description={`${n.kind === "trigger" ? "Starts an automation. " : ""}${n.description}`}
            />
          ))}
        </RowGroup>
      ) : null}

      {entries.length > 0 ? (
        <RowGroup
          title="Ready-made"
          headingLevel={3}
          note={on ? undefined : "These are added when you switch it on."}
        >
          {entries.map((e) => {
            const installed = automations.data?.find((a) => a.id === e.installedId);
            const state = !e.installed
              ? "Not added yet"
              : e.kind === "automation" && installed
                ? installed.enabled
                  ? "Added, running"
                  : "Added, switched off"
                : "Added";
            return (
              <LinkRow
                key={e.id}
                to={
                  e.installed && e.installedId
                    ? `${KIND_PATH[e.kind]}/${e.installedId}`
                    : listingPath(e.id)
                }
                // an agent in its own look; a skill or a routine as its icon
                icon={<EntryMark entry={e} size="sm" />}
                label={e.name}
                description={`${KIND_WORD[e.kind]}. ${e.summary}`}
                value={
                  <Badge dot variant={e.installed ? "success" : "neutral"}>
                    {state}
                  </Badge>
                }
              />
            );
          })}
        </RowGroup>
      ) : null}
    </div>
  );
}
