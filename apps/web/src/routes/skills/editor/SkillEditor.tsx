import { Banner, Button, SkeletonList } from "@polvo/ui";
import { useParams } from "react-router";

import { useAgents, useSkill } from "../../../api";
import { PageScaffold } from "../../../components/PageScaffold";
import { EditorForm } from "./EditorForm";

/** Routes `/skills/new` and `/skills/:skillId/edit`. */
export function SkillEditor() {
  const { skillId = "" } = useParams();
  return skillId === "" ? <EditorForm /> : <EditExisting skillId={skillId} />;
}

function EditExisting({ skillId }: { skillId: string }) {
  const skill = useSkill(skillId);
  const agents = useAgents();
  if (skill.data && agents.data) return <EditorForm key={skill.data.id} skill={skill.data} />;
  return (
    <PageScaffold title="Edit skill" back={`/skills/${skillId}`}>
      {skill.isError || agents.isError ? (
        <Banner
          tone="danger"
          title="Couldn't open this skill."
          action={
            <Button
              size="sm"
              onClick={() => {
                void skill.refetch();
                void agents.refetch();
              }}
            >
              Try again
            </Button>
          }
        >
          It may have been deleted. Your other skills are fine.
        </Banner>
      ) : (
        <SkeletonList rows={4} label="Loading the skill" />
      )}
    </PageScaffold>
  );
}
