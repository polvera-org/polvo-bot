import {
  AgentAvatar,
  Badge,
  Button,
  Card,
  CardBody,
  Markdown,
  PageHeader,
  Property,
  PropertyList,
} from "@polvo/ui";
import { ArrowLeft, MessageSquare } from "lucide-react";
import { useNavigate, useParams } from "react-router";

import { useAgent, useSkills, useWorkspaces } from "../../api";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { formatStamp } from "../../lib/dates";

/** Route `/agents/:agentId`: read-only profile. The editor lands in a later step. */
export function AgentDetail() {
  const { agentId = "" } = useParams();
  const agent = useAgent(agentId);
  const skills = useSkills().data ?? [];
  const workspaces = useWorkspaces().data ?? [];
  const navigate = useNavigate();

  return (
    <section className="page page--reading">
      <QueryView
        query={agent}
        label="this agent"
        empty={{ title: "Agent not found" }}
        isEmpty={() => false}
      >
        {(a) => (
          <>
            <PageHeader
              leading={<AgentAvatar seed={agentSeed(a)} name={a.name} size="lg" />}
              title={a.name}
              description={a.job}
              secondaryActions={
                <Button
                  variant="ghost"
                  leadingIcon={<ArrowLeft />}
                  onClick={() => void navigate("/agents")}
                >
                  All agents
                </Button>
              }
              primaryAction={
                a.directChat ? (
                  <Button
                    variant="primary"
                    leadingIcon={<MessageSquare />}
                    onClick={() => void navigate("/")}
                  >
                    Chat
                  </Button>
                ) : undefined
              }
            />
            <PropertyList>
              <Property label="Slug">{a.slug}</Property>
              <Property label="Harness">
                {a.harness ? `${a.harness} / ${a.model ?? "default"}` : "Router picks"}
              </Property>
              <Property label="Workspace">
                {workspaces.find((w) => w.id === a.defaultWorkspaceId)?.name ?? "Scratch"}
              </Property>
              <Property label="Chat">{a.directChat ? "Direct chat" : "Delegate only"}</Property>
              <Property label="Skills">
                {a.skills.length === 0
                  ? "None"
                  : a.skills
                      .map((id) => skills.find((s) => s.id === id)?.name ?? "unknown")
                      .join(", ")}
              </Property>
              <Property label="Tools">
                {a.allowedTools.length === 0 ? "Harness defaults" : a.allowedTools.join(", ")}
              </Property>
              <Property label="Origin">
                {a.isBundled ? (
                  <Badge>Bundled {a.bundledVersion}</Badge>
                ) : (
                  `Made by ${a.createdByKind}`
                )}
              </Property>
              <Property label="Updated">{formatStamp(a.updatedAt)}</Property>
            </PropertyList>
            {a.instructions ? (
              <Card>
                <CardBody>
                  <Markdown>{a.instructions}</Markdown>
                </CardBody>
              </Card>
            ) : null}
          </>
        )}
      </QueryView>
    </section>
  );
}
