import { Card, CardBody, IconButton, Markdown, Property, PropertyList } from "@polvo/ui";
import { Pencil } from "lucide-react";
import { useNavigate, useParams } from "react-router";

import { useAgents, useSkill } from "../../api";
import { QueryView } from "../../components/QueryView";
import { formatStamp } from "../../lib/dates";
import { PageScaffold } from "../../components/PageScaffold";

/** Route `/skills/:skillId`: the skill body, read-only for now. */
export function SkillDetail() {
  const { skillId = "" } = useParams();
  const skill = useSkill(skillId);
  const agents = useAgents().data ?? [];
  const navigate = useNavigate();
  return (
    <PageScaffold
      title={skill.data?.name ?? "Skill"}
      subtitle={skill.data?.description || undefined}
      back="/skills"
      actions={
        <IconButton
          icon={<Pencil />}
          aria-label="Edit"
          onClick={() => void navigate(`/skills/${skillId}/edit`)}
        />
      }
    >
      <QueryView
        query={skill}
        label="this skill"
        empty={{ title: "Skill not found" }}
        isEmpty={() => false}
      >
        {(s) => (
          <>
            <PropertyList>
              <Property label="Used by">
                {agents
                  .filter((a) => a.skills.includes(s.id))
                  .map((a) => a.name)
                  .join(", ") || "No agent yet"}
              </Property>
              <Property label="Origin">
                {s.isBundled ? `Bundled ${s.bundledVersion ?? ""}` : `Made by ${s.createdByKind}`}
              </Property>
              <Property label="Updated">{formatStamp(s.updatedAt)}</Property>
            </PropertyList>
            <Card>
              <CardBody>
                <Markdown>{s.body || "_Empty skill._"}</Markdown>
              </CardBody>
            </Card>
          </>
        )}
      </QueryView>
    </PageScaffold>
  );
}
