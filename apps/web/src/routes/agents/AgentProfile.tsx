import {
  AgentAvatar,
  Badge,
  IconButton,
  Card,
  CardBody,
  Markdown,
  Property,
  PropertyList,
} from "@polvo/ui";
import { MessageCircle, Pencil } from "lucide-react";
import { useNavigate, useParams } from "react-router";

import { useAgent, useSkills, useThreads, useWorkspaces } from "../../api";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { formatStamp } from "../../lib/dates";
import { PageScaffold } from "../../components/PageScaffold";

/** Route `/agents/:agentId`: who this agent is. Message it, or open the editor. */
export function AgentProfile() {
  const { agentId = "" } = useParams();
  const agent = useAgent(agentId);
  const skills = useSkills().data ?? [];
  const workspaces = useWorkspaces().data ?? [];
  const navigate = useNavigate();
  const thread = (useThreads().data ?? []).find((t) => t.kind === "agent" && t.agentId === agentId);
  const a = agent.data;

  return (
    <PageScaffold
      title={a?.name ?? "Agent"}
      subtitle={a?.job || undefined}
      media={a ? <AgentAvatar seed={agentSeed(a)} size={36} /> : undefined}
      back="/agents"
      actions={
        <>
          {a?.directChat && thread ? (
            <IconButton
              icon={<MessageCircle />}
              aria-label={`Message ${a.name}`}
              onClick={() => void navigate(`/chat/${thread.id}`)}
            />
          ) : null}
          <IconButton
            icon={<Pencil />}
            aria-label="Edit"
            onClick={() => void navigate(`/agents/${agentId}/edit`)}
          />
        </>
      }
    >
      <QueryView
        query={agent}
        label="this agent"
        empty={{ title: "Agent not found" }}
        isEmpty={() => false}
      >
        {(a) => (
          <>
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
    </PageScaffold>
  );
}
