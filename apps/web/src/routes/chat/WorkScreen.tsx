import { AgentAvatar, Banner, Button, SkeletonList } from "@polvo/ui";
import { useParams } from "react-router";

import { useRefreshSession, useSession } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { useAgentLook } from "../../lib/agents";
import { Scroll } from "./Scroll";
import { buildTranscript } from "./transcript";
import { useLiveRun } from "./useLiveRun";

import "./chat.css";

/**
 * Route `/chat/:threadId/work/:sessionId`: what an agent did when another agent handed it a task.
 * Read-only: you talk to the agent you asked, not to its helper.
 */
export function WorkScreen() {
  const { threadId = "", sessionId = "" } = useParams();
  return <Work key={sessionId} threadId={threadId} sessionId={sessionId} />;
}

function Work({ threadId, sessionId }: { threadId: string; sessionId: string }) {
  const detail = useSession(sessionId);
  const refresh = useRefreshSession(sessionId);
  const lookOf = useAgentLook();
  const { live, running, lost, failure } = useLiveRun(detail.data?.activeRun, refresh);
  const parent = `/chat/${threadId}`;

  if (detail.isPending) {
    return (
      <PageScaffold title="Handed-off work" back={parent}>
        <SkeletonList label="Loading" />
      </PageScaffold>
    );
  }
  if (detail.isError) {
    return (
      <PageScaffold title="Handed-off work" back={parent}>
        <Banner
          tone="danger"
          title="Couldn't load this."
          action={
            <Button size="sm" onClick={() => void detail.refetch()}>
              Try again
            </Button>
          }
        />
      </PageScaffold>
    );
  }

  const { session } = detail.data;
  const agent = lookOf(session.agentId);
  return (
    <PageScaffold
      title={agent.name}
      subtitle={running ? "Working on a handed-off task…" : "Handed-off task"}
      media={<AgentAvatar seed={agent.seed} size={36} state={running ? "working" : "idle"} />}
      back={parent}
      padded={false}
    >
      <Scroll
        items={buildTranscript(detail.data, live?.runId ?? null)}
        live={live}
        running={running}
        failure={failure}
        lost={lost}
        agent={agent}
        session={session}
      />
    </PageScaffold>
  );
}
