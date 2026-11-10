import { AgentAvatar } from "@polvo/ui";
import { Link } from "react-router";

import type { Agent, Skill } from "../../api";
import { agentSeed } from "../../lib/agents";
import { skillTitle } from "../../lib/skills";
import { ORIGIN_LABEL, originOf, trimLine } from "./lib";

const SHOWN = 4;

/** One skill in the list: its name, the "use this when" line, and who has it. The whole row is the link. */
export function SkillRow({
  skill,
  users,
  showOrigin,
}: {
  skill: Skill;
  users: Agent[];
  showOrigin: boolean;
}) {
  const extra = users.length - SHOWN;
  return (
    <Link to={`/skills/${skill.id}`} className="skill-row">
      <span className="skill-row__text">
        <span className="skill-row__name">{skillTitle(skill.name)}</span>
        <span className="skill-row__line">{trimLine(skill.description)}</span>
        <span className="skill-row__meta">
          {showOrigin ? <span>{ORIGIN_LABEL[originOf(skill)]}</span> : null}
          {showOrigin && users.length === 0 ? <span aria-hidden="true"> · </span> : null}
          {users.length === 0 ? <span>Nobody has it yet</span> : null}
        </span>
      </span>
      {users.length > 0 ? (
        <span
          className="skill-row__who"
          role="img"
          aria-label={`Used by ${users.map((u) => u.name).join(", ")}`}
        >
          {users.slice(0, SHOWN).map((a) => (
            <AgentAvatar key={a.id} seed={agentSeed(a)} size="xs" />
          ))}
          {extra > 0 ? <span className="skill-row__more">+{extra}</span> : null}
        </span>
      ) : null}
    </Link>
  );
}
