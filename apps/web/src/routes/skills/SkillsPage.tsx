import { Badge, Button, ListGroup, ListRow, PageHeader } from "@polvo/ui";
import { Plus, Sparkles } from "lucide-react";
import { useNavigate } from "react-router";

import { useAgents, useSkills } from "../../api";
import { QueryView } from "../../components/QueryView";

/** Route `/skills`: reusable instructions agents load on demand. */
export function SkillsPage() {
  const skills = useSkills();
  const agents = useAgents().data ?? [];
  const navigate = useNavigate();
  return (
    <section className="page page--reading">
      <PageHeader
        title="Skills"
        description="Instructions an agent loads only when the task needs them."
        primaryAction={
          <Button
            variant="primary"
            leadingIcon={<Plus />}
            disabled
            title="Editing arrives in a later step"
          >
            New skill
          </Button>
        }
      />
      <QueryView
        query={skills}
        label="skills"
        empty={{ icon: <Sparkles />, title: "No skills yet" }}
      >
        {(list) => (
          <ListGroup title={`${list.length} skills`} sticky={false}>
            {list.map((s) => {
              const users = agents.filter((a) => a.skills.includes(s.id)).length;
              return (
                <ListRow
                  key={s.id}
                  title={s.name}
                  subtitle={s.description}
                  signals={s.isBundled ? [<Badge key="b">Bundled</Badge>] : undefined}
                  trailing={
                    <span className="text-muted">
                      {users === 1 ? "1 agent" : `${users} agents`}
                    </span>
                  }
                  onClick={() => void navigate(`/skills/${s.id}`)}
                />
              );
            })}
          </ListGroup>
        )}
      </QueryView>
    </section>
  );
}
