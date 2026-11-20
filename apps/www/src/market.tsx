/*
 * Connections, as a small marketplace: what you can add to polvo, in three kinds. A switch picks
 * the kind; each entry is printed on the page with its icon, one line of what it does, what it
 * is tied to, and where it stands (built in, available, soon).
 *
 * The three lists lie in the same place and only the chosen one shows, so the section keeps the
 * height of the longest and the page does not move when you switch.
 */
import { PolvoCharacter, SegmentedControl, generatePolvoAgent } from "@polvo/ui";
import { useState, type ReactNode } from "react";

import { CAST, isCastId } from "./cast";
import { CONNECTIONS, type MarketKind, type MarketState } from "./content";
import { Icon } from "./icons";

function Entry({
  id,
  mark,
  name,
  text,
  note,
  state,
}: {
  id: string;
  mark: ReactNode;
  name: string;
  text: string;
  /** One quiet fact under the line: its kind, the skill it brings, who uses it. */
  note: string;
  state: MarketState;
}) {
  return (
    <li className={state === "soon" ? "conn is-soon" : "conn"} data-connection={id}>
      <span className="conn__icon">{mark}</span>
      <h3>
        {name}
        <span className={`conn__state conn__state--${state}`}>{CONNECTIONS.states[state]}</span>
      </h3>
      <p>{text}</p>
      <p className="conn__note">{note}</p>
    </li>
  );
}

const agentSpec = (seed: string) => (isCastId(seed) ? CAST[seed] : generatePolvoAgent(seed));

export function Market() {
  const c = CONNECTIONS;
  const [kind, setKind] = useState<MarketKind>("apps");
  const lists: Record<MarketKind, ReactNode> = {
    apps: c.items.map((item) => (
      <Entry
        key={item.name}
        id={item.icon}
        mark={<Icon name={item.icon} size={28} weight="regular" />}
        name={item.name}
        text={item.text}
        note={item.note}
        state={item.state}
      />
    )),
    agents: c.agents.map((agent) => (
      <Entry
        key={agent.name}
        id={agent.seed}
        mark={<PolvoCharacter spec={agentSpec(agent.seed)} size={40} label="" />}
        name={agent.name}
        text={agent.text}
        note={`${c.agentNote}: ${agent.note}`}
        state={agent.state}
      />
    )),
    skills: c.skills.map((skill) => (
      <Entry
        key={skill.name}
        id={skill.icon}
        mark={<Icon name={skill.icon} size={28} weight="regular" />}
        name={skill.name}
        text={skill.text}
        note={`${c.skillNote}: ${skill.note}`}
        state={skill.state}
      />
    )),
  };
  const counts = { apps: c.items.length, agents: c.agents.length, skills: c.skills.length };
  return (
    <div className="market">
      <SegmentedControl
        aria-label={c.kindLabel}
        value={kind}
        onValueChange={(next) => setKind(next as MarketKind)}
        options={c.kinds.map((k) => ({ value: k.id, label: k.label, count: counts[k.id] }))}
      />
      <div className="market__lists">
        {c.kinds.map((k) => (
          <div
            key={k.id}
            className="market__list"
            data-kind={k.id}
            inert={k.id !== kind}
            aria-hidden={k.id !== kind}
          >
            <ul className="conns" aria-label={k.label}>
              {lists[k.id]}
            </ul>
            {k.id === "skills" ? <p className="market__more">{c.skillsMore}</p> : null}
          </div>
        ))}
      </div>
      <p className="market__legend">{c.legend}</p>
    </div>
  );
}
