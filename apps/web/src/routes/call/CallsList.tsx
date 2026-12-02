import { PhoneIcon } from "@phosphor-icons/react/dist/csr/Phone";
import {
  AgentAvatar,
  Banner,
  Button,
  EmptyState,
  Icon,
  ListGroup,
  ListRow,
  SkeletonList,
} from "@polvo/ui";
import { useNavigate, useParams } from "react-router";

import { useAgents, useCalls, useThreads, type CallSummary } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { lookOf, UNKNOWN_AGENT } from "../../lib/agents";
import { formatStamp } from "../../lib/dates";
import { callLength } from "./words";

import "./calls.css";

/** "4 min · 2 pieces of work", or "Still going". */
function rowFacts(c: CallSummary): string {
  const length = c.live || c.durationMs === null ? "Still going" : callLength(c.durationMs);
  const work = c.taskCount === 0 ? null : c.taskCount === 1 ? "1 piece of work" : `${c.taskCount} pieces of work`;
  return [formatStamp(c.startedAt), length, work].filter(Boolean).join(" · ");
}

/**
 * Route `/chats/:agentId/calls`: the voice calls with one agent, newest first, a page at a time,
 * reached from the chat's "…" menu (beside "All chats with …"). Each row: when, how long, the
 * first words and the work started; it opens the call.
 */
export function CallsList() {
  const { agentId = "" } = useParams();
  const agent = useAgents().data?.find((a) => a.id === agentId);
  const look = agent ? lookOf(agent) : UNKNOWN_AGENT;
  const calls = useCalls(agentId);
  const navigate = useNavigate();
  const main = useThreads().data?.find((t) => t.agentId === agentId && t.isDefault !== false);
  const list = calls.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <PageScaffold
      title={agent ? `Calls with ${agent.name}` : "Calls"}
      back={main ? `/chat/${main.id}` : "/"}
      media={<AgentAvatar seed={look.seed} size={40} />}
    >
      <div className="calls-list">
        {calls.isPending ? (
          <SkeletonList label="Loading calls" rows={5} />
        ) : calls.isError ? (
          <Banner
            tone="danger"
            title="Couldn't load these calls."
            action={
              <Button size="sm" onClick={() => void calls.refetch()}>
                Try again
              </Button>
            }
          />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<Icon icon={PhoneIcon} size={40} />}
            title="No calls yet"
            description={`Calls with ${look.name} are kept here once they end.`}
          />
        ) : (
          <ListGroup aria-label="Calls" sticky={false}>
            {list.map((c) => (
              <ListRow
                key={c.id}
                data-testid="call-row"
                leading={<Icon icon={PhoneIcon} />}
                title={c.firstWords || "Nothing was said"}
                subtitle={rowFacts(c)}
                onClick={() => void navigate(`/calls/${c.id}`)}
              />
            ))}
          </ListGroup>
        )}
        {calls.hasNextPage ? (
          <div className="calls-list__more">
            <Button
              variant="ghost"
              loading={calls.isFetchingNextPage}
              onClick={() => void calls.fetchNextPage()}
            >
              Show more
            </Button>
          </div>
        ) : null}
      </div>
    </PageScaffold>
  );
}
