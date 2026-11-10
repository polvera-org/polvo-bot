import { useParams } from "react-router";

import { useSkill } from "../../../api";
import { ComingSoon } from "../../../components/ComingSoon";

/** Routes `/skills/new` and `/skills/:skillId/edit`. */
export function SkillEditor() {
  const { skillId = "" } = useParams();
  const skill = useSkill(skillId);
  const editing = skillId !== "";
  return (
    <ComingSoon
      step="ui-skill-editor"
      title={editing ? `Edit ${skill.data?.name ?? "skill"}` : "New skill"}
      back={editing ? `/skills/${skillId}` : "/skills"}
    >
      Write down how to do something once, so any agent can do it the same way.
    </ComingSoon>
  );
}
