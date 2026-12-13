import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { PauseIcon } from "@phosphor-icons/react/dist/csr/Pause";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import {
  AgentAvatar,
  Banner,
  Button,
  ConfirmDialog,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  SkeletonList,
  StatusPill,
  useToast,
} from "@polvo/ui";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";

import { useAgent, useAgents, useCreateAgent, useDeleteAgent, useThreads } from "../../api";
import { useAgentProfile, usePauseAgent } from "../../api/agentProfile";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { useMessageAgent } from "../../lib/messageAgent";
import { ScorecardSection } from "./ScorecardSection";
import { ProfileBody } from "./ProfileBody";
import { copyName, PRESENCE_TONE, presenceOf } from "./profileText";
import "./agents.css";

/** Route `/agents/:agentId`: who this agent is. Message it, or open the editor. */
export function AgentProfile() {
  const { agentId = "" } = useParams();
  const agent = useAgent(agentId);
  const profile = useAgentProfile(agentId);
  const threads = useThreads().data;
  const allAgents = useAgents().data ?? [];
  const navigate = useNavigate();
  const { toast } = useToast();
  const pause = usePauseAgent();
  const create = useCreateAgent();
  const remove = useDeleteAgent();
  const chat = useMessageAgent();
  const [confirming, setConfirming] = useState(false);

  const a = agent.data;
  const thread = threads?.find((t) => t.kind === "agent" && t.agentId === agentId && t.isDefault !== false);
  const readiness = profile.data?.readiness;
  const paused = profile.data?.paused ?? false;
  const presence = presenceOf(thread, readiness);

  const togglePause = () => {
    if (!a) return;
    const next = !paused;
    pause.mutate(
      { id: a.id, paused: next },
      {
        onSuccess: () =>
          toast({
            title: next ? `${a.name} is paused.` : `${a.name} is back at work.`,
            description: next ? "It takes no new work until you resume it. Its chat stays." : undefined,
            variant: "success",
            action: {
              label: next ? "Resume" : "Pause again",
              onClick: () => pause.mutate({ id: a.id, paused: !next }),
            },
          }),
        onError: () =>
          toast({ title: "Couldn't change that.", description: "Try again in a moment.", variant: "danger" }),
      },
    );
  };

  const duplicate = () => {
    if (!a) return;
    create.mutate(
      {
        name: copyName(
          a.name,
          allAgents.map((x) => x.name),
        ),
        job: a.job,
        instructions: a.instructions,
        harness: a.harness,
        model: a.model,
        defaultWorkspaceId: a.defaultWorkspaceId,
        allowedTools: a.allowedTools,
        skills: a.skills,
        // A different seed, so the copy is a different octopus you can tell apart.
        avatarSeed: `${agentSeed(a)} two`,
        directChat: a.directChat,
        traits: a.traits ?? [],
        credentialIds: a.credentialIds ?? [],
        perRunLimitUsd: a.perRunLimitUsd ?? null,
        weeklyLimitUsd: a.weeklyLimitUsd ?? null,
      },
      {
        onSuccess: (made) => {
          toast({ title: `Made ${made.name}.`, description: "It starts with the same setup.", variant: "success" });
          void navigate(`/agents/${made.id}`);
        },
        onError: () =>
          toast({ title: "Couldn't make a copy.", description: "Try again in a moment.", variant: "danger" }),
      },
    );
  };

  const doDelete = () => {
    if (!a) return;
    remove.mutate(a.id, {
      onSuccess: () => {
        setConfirming(false);
        toast({ title: `${a.name} was deleted.`, description: "Its chat stays readable.", variant: "info" });
        void navigate("/agents", { replace: true });
      },
      onError: () => {
        setConfirming(false);
        toast({ title: "Couldn't delete it.", description: "Nothing was changed. Try again.", variant: "danger" });
      },
    });
  };

  return (
    <PageScaffold
      title={a?.name ?? "Agent"}
      back="/agents"
      actions={
        a ? (
          <Menu
            aria-label={`More about ${a.name}`}
            trigger={(p) => (
              <IconButton {...p} icon={<Icon icon={DotsThreeIcon} />} aria-label="More" />
            )}
          >
            <MenuItem icon={<Icon icon={CopyIcon} />} onSelect={duplicate}>
              Make a copy
            </MenuItem>
            <MenuItem
              icon={<Icon icon={paused ? PlayIcon : PauseIcon} />}
              onSelect={togglePause}
            >
              {paused ? "Resume" : "Pause"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Icon icon={TrashIcon} />} danger onSelect={() => setConfirming(true)}>
              Delete {a.name}…
            </MenuItem>
          </Menu>
        ) : undefined
      }
    >
      <QueryView
        query={agent}
        label="this agent"
        empty={{ title: "Agent not found" }}
        isEmpty={() => false}
      >
        {(ag) => (
          <div className="agent-profile">
            <section className="agent-hero" aria-label={`About ${ag.name}`}>
              {/* The agent itself, alive on the page: its face and glyph are its state. */}
              <AgentAvatar seed={agentSeed(ag)} size="2xl" animated state={presence.avatar} />
              <p className="agent-hero__presence" data-state={presence.avatar}>
                <StatusPill
                  tone={PRESENCE_TONE[presence.avatar]}
                  icon={null}
                  className="agent-hero__state"
                >
                  {presence.line}
                </StatusPill>
                {ag.directChat ? "" : ". Only other agents ask it"}
              </p>
              <p className="agent-hero__job">{ag.job || "No job written yet."}</p>
              <div className="agent-hero__actions">
                {ag.directChat ? (
                  <>
                    {/* Sky: talking to an agent is the conversation, not a consent. */}
                    {/* No chat yet is fine: the first click makes it. */}
                    <Button
                      variant="sky"
                      disabled={chat.pending}
                      onClick={() => chat.message(ag.id)}
                    >
                      Message {ag.name}
                    </Button>
                    <Button onClick={() => void navigate(`/agents/${ag.id}/edit`)}>Edit</Button>
                  </>
                ) : (
                  <Button variant="primary" onClick={() => void navigate(`/agents/${ag.id}/edit`)}>
                    Edit
                  </Button>
                )}
              </div>
            </section>

            {readiness && readiness.status !== "ready" ? (
              <Banner
                tone="warning"
                title={readiness.status === "paused" ? `${ag.name} is paused.` : `${ag.name} can't work right now.`}
                action={
                  readiness.status === "paused" ? (
                    <Button size="sm" onClick={togglePause}>
                      Resume
                    </Button>
                  ) : readiness.fixTo ? (
                    <Button size="sm" onClick={() => void navigate(readiness.fixTo ?? "/")}>
                      {readiness.fixLabel ?? "Fix it"}
                    </Button>
                  ) : undefined
                }
              >
                {readiness.reason}
              </Banner>
            ) : null}

            {profile.isPending ? (
              <SkeletonList label="Loading what it can do" />
            ) : profile.isError ? (
              <Banner
                tone="danger"
                title="Couldn't load what it can do."
                action={
                  <Button size="sm" onClick={() => void profile.refetch()}>
                    Try again
                  </Button>
                }
              />
            ) : (
              <ProfileBody agent={ag} profile={profile.data} thread={thread} />
            )}
            <ScorecardSection key={ag.id} agentId={ag.id} />
          </div>
        )}
      </QueryView>

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={doDelete}
        loading={remove.isPending}
        title={`Delete ${a?.name ?? "this agent"}?`}
        description={`You lose its instructions, its skills and permissions, and its place on the team. Its chat stays, and you can still read it. This can't be undone.`}
        confirmLabel="Delete"
        irreversible
      />
    </PageScaffold>
  );
}
