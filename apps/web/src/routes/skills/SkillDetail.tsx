import { Button, Card, CardBody, Markdown, PageHeader, Property, PropertyList } from "@polvo/ui";
import { ArrowLeft } from "lucide-react";
import { useNavigate, useParams } from "react-router";

import { useAgents, useSkill } from "../../api";
import { QueryView } from "../../components/QueryView";
import { formatStamp } from "../../lib/dates";

/** Route `/skills/:skillId`: the skill body, read-only for now. */
export function SkillDetail() {
  const { skillId = "" } = useParams();
  const skill = useSkill(skillId);
  const agents = useAgents().data ?? [];
  const navigate = useNavigate();
  return (
    <section className="page page--reading">
      <QueryView
        query={skill}
        label="this skill"
        empty={{ title: "Skill not found" }}
        isEmpty={() => false}
      >
        {(s) => (
          <>
            <PageHeader
              title={s.name}
              description={s.description}
              secondaryActions={
                <Button
                  variant="ghost"
                  leadingIcon={<ArrowLeft />}
                  onClick={() => void navigate("/skills")}
                >
                  All skills
                </Button>
              }
            />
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
    </section>
  );
}
