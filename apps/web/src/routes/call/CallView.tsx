import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { AgentAvatar, Banner, Button, ConfirmDialog, Icon, SkeletonList, useToast } from "@polvo/ui";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";

import { errorMessage, useAgents, useCall, useDeleteCall, useThreads } from "../../api";
import { CallLog } from "../../components/CallLog";
import { CallTasks } from "../../components/CallTasks";
import { PageScaffold } from "../../components/PageScaffold";
import { lookOf, UNKNOWN_AGENT } from "../../lib/agents";
import { formatStamp } from "../../lib/dates";
import { callLength } from "./words";

import "./calls.css";

/**
 * Route `/calls/:callId`: one voice call from the Calls list (or a call card's link). When and how
 * long, the work started in it (each opens its work, through the agent's main chat), the
 * transcript the chat's card unfolds, and Delete. A live call cannot be deleted; the button says
 * so by not being there.
 */
export function CallView() {
  const { callId = "" } = useParams();
  const call = useCall(callId);
  const agentId = call.data?.agentId;
  const agent = useAgents().data?.find((a) => a.id === agentId);
  const look = agent ? lookOf(agent) : UNKNOWN_AGENT;
  const main = useThreads().data?.find((t) => t.agentId === agentId && t.isDefault !== false);
  const remove = useDeleteCall();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [confirming, setConfirming] = useState(false);
  const back = agentId ? `/chats/${agentId}/calls` : "/";

  if (call.isPending)
    return (
      <PageScaffold title="Call" back={back}>
        <SkeletonList label="Loading the call" rows={4} />
      </PageScaffold>
    );
  if (call.isError || !call.data)
    return (
      <PageScaffold title="Call" back={back}>
        <Banner
          tone="danger"
          title="Couldn't open this call."
          action={
            <Button size="sm" onClick={() => void call.refetch()}>
              Try again
            </Button>
          }
        >
          It may have been deleted.
        </Banner>
      </PageScaffold>
    );

  const c = call.data;
  const length = c.live || c.durationMs === null ? "Still going" : callLength(c.durationMs);
  const confirm = () =>
    remove.mutate(c.id, {
      onSuccess: () => {
        setConfirming(false);
        toast({ title: "Call deleted", variant: "success" });
        void navigate(back, { replace: true });
      },
      onError: (err) => {
        setConfirming(false);
        toast({ title: errorMessage(err, "Couldn't delete it. Try again."), variant: "danger" });
      },
    });

  return (
    <PageScaffold
      title={agent ? `Call with ${agent.name}` : "Call"}
      back={back}
      media={<AgentAvatar seed={look.seed} size={40} />}
      actions={
        c.live ? null : (
          <Button
            variant="ghost"
            leadingIcon={<Icon icon={TrashIcon} />}
            onClick={() => setConfirming(true)}
            data-testid="delete-call"
          >
            Delete
          </Button>
        )
      }
    >
      <div className="call-view">
        <p className="call-view__facts">
          {formatStamp(c.startedAt)} · {length}
        </p>
        {c.tasks.length > 0 ? (
          <section className="call-view__section" aria-labelledby="call-work">
            <h2 id="call-work" className="call-view__heading">
              Work started in the call
            </h2>
            <CallTasks
              tasks={c.tasks}
              linkOf={main ? (sessionId) => `/chat/${main.id}/work/${sessionId}` : null}
            />
          </section>
        ) : null}
        <section className="call-view__section" aria-labelledby="call-transcript">
          <h2 id="call-transcript" className="call-view__heading">
            Transcript
          </h2>
          <CallLog lines={c.lines} agentName={look.name} />
        </section>
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={confirm}
        title="Delete this call?"
        description="Its transcript and the work started in it are removed. The note in the chat stays. This cannot be undone."
        confirmLabel="Delete call"
        irreversible
        loading={remove.isPending}
      />
    </PageScaffold>
  );
}
