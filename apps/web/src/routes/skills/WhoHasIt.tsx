import { UserPlusIcon } from "@phosphor-icons/react/dist/csr/UserPlus";
import { AgentAvatar, Banner, Button, Icon, NavRow, RowGroup, Sheet, Switch } from "@polvo/ui";
import { Link } from "react-router";

import type { Agent, Skill } from "../../api";
import { agentSeed } from "../../lib/agents";
import { skillTitle } from "../../lib/skills";
import type { useHolders } from "./useHolders";

type Holders = ReturnType<typeof useHolders>;

/** "Who has it": the agents as tappable avatars, a nudge when nobody does, and one sheet to change it. */
export function WhoHasIt({
  skill,
  holders,
  open,
  onOpenChange,
}: {
  skill: Skill;
  holders: Holders;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { holders: list, all, agents } = holders;
  return (
    <section className="skill-who" aria-labelledby="skill-who-title">
      <div className="skill-who__head">
        <h2 id="skill-who-title" className="skill-side__title">
          Who has it
        </h2>
        {list.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Icon icon={UserPlusIcon} />}
            onClick={() => onOpenChange(true)}
          >
            Change
          </Button>
        ) : null}
      </div>

      {agents.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load your agents."
          action={
            <Button size="sm" onClick={() => void agents.refetch()}>
              Try again
            </Button>
          }
        />
      ) : list.length > 0 ? (
        <ul className="skill-who__list">
          {list.map((a) => (
            <li key={a.id}>
              <Link to={`/agents/${a.id}`} className="skill-who__chip">
                <AgentAvatar
                  seed={agentSeed(a)}
                  size="sm"
                  animated={holders.justGiven === a.id}
                  mood={holders.justGiven === a.id ? "happy" : undefined}
                />
                <span className="skill-who__name">{a.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : agents.isPending ? (
        <p className="skill-side__muted">Looking for your agents…</p>
      ) : (
        <div className="skill-nudge">
          <p className="skill-nudge__text">
            <strong>Nobody has this yet.</strong> A skill only helps once an agent has it.
          </p>
          <Button
            variant="primary"
            size="sm"
            disabled={all.length === 0}
            onClick={() => onOpenChange(true)}
          >
            Give it to an agent
          </Button>
          {all.length === 0 ? (
            <p className="skill-side__muted">Make an agent first, then come back.</p>
          ) : null}
        </div>
      )}

      <Sheet
        open={open}
        onClose={() => onOpenChange(false)}
        title={`Who has ${skillTitle(skill.name)}`}
        description="Switch an agent on or off. It applies at once, from the next time they start work."
        padded={false}
        footer={
          <Button variant="primary" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        }
      >
        <RowGroup className="skill-who__sheet">
          {all.map((a: Agent) => (
            <NavRow
              key={a.id}
              icon={<AgentAvatar seed={agentSeed(a)} size="sm" />}
              label={a.name}
              description={a.job || undefined}
              trailing={
                <Switch
                  aria-label={`Give it to ${a.name}`}
                  checked={holders.has(a)}
                  onCheckedChange={(on) => holders.set(a, on)}
                />
              }
            />
          ))}
        </RowGroup>
      </Sheet>
    </section>
  );
}
