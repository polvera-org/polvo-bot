import {
  AgentAvatar,
  Badge,
  Banner,
  Button,
  EmptyState,
  ListGroup,
  ListRow,
  PageHeader,
  SegmentedControl,
  SkeletonList,
} from "@polvo/ui";
import { MessageSquare, SquarePen } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";

import { useSessions, type Session } from "../../api";
import { UNTITLED_CHAT } from "../../layout/nav";
import { useAgentLook } from "../../lib/agents";
import { relativeDay } from "../../lib/dates";

const STATUS: Partial<
  Record<Session["status"], { label: string; variant: "accent" | "warning" | "danger" }>
> = {
  running: { label: "Running", variant: "accent" },
  awaiting_approval: { label: "Needs approval", variant: "warning" },
  error: { label: "Error", variant: "danger" },
};

/** Route `/chats`: every session, newest first, grouped by day. */
export function ChatsPage() {
  const sessions = useSessions();
  const navigate = useNavigate();
  const lookOf = useAgentLook();
  const [filter, setFilter] = useState("top");

  const all = sessions.data ?? [];
  const shown = filter === "top" ? all.filter((s) => s.parentSessionId === null) : all;
  const groups = new Map<string, Session[]>();
  for (const s of shown) {
    const day = relativeDay(s.updatedAt);
    groups.set(day, [...(groups.get(day) ?? []), s]);
  }

  return (
    <section className="page page--reading">
      <PageHeader
        title="Chats"
        description="Every session in this space, newest first."
        primaryAction={
          <Button variant="primary" leadingIcon={<SquarePen />} onClick={() => void navigate("/")}>
            New chat
          </Button>
        }
      />
      <SegmentedControl
        aria-label="Which chats"
        options={[
          { value: "top", label: "Started by you" },
          { value: "all", label: "Including delegated" },
        ]}
        value={filter}
        onValueChange={setFilter}
        size="sm"
      />
      {sessions.isPending ? (
        <SkeletonList label="Loading chats" />
      ) : sessions.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load your chats."
          action={
            <Button size="sm" onClick={() => void sessions.refetch()}>
              Try again
            </Button>
          }
        />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={<MessageSquare />}
          title="No chats yet"
          description="Start one from the home screen."
          action={
            <Button variant="primary" onClick={() => void navigate("/")}>
              New chat
            </Button>
          }
        />
      ) : (
        [...groups].map(([day, rows]) => (
          <ListGroup key={day} title={day}>
            {rows.map((s) => {
              const agent = lookOf(s.agentId);
              const status = STATUS[s.status];
              return (
                <ListRow
                  key={s.id}
                  title={s.title || UNTITLED_CHAT}
                  subtitle={`${agent.name} · ${s.harness}`}
                  leading={<AgentAvatar seed={agent.seed} size="sm" />}
                  signals={
                    status
                      ? [
                          <Badge key="s" variant={status.variant} dot>
                            {status.label}
                          </Badge>,
                        ]
                      : s.changes === "uncommitted"
                        ? [
                            <Badge key="c" variant="warning">
                              Uncommitted
                            </Badge>,
                          ]
                        : undefined
                  }
                  onClick={() => void navigate(`/chat/${s.id}`)}
                />
              );
            })}
          </ListGroup>
        ))
      )}
    </section>
  );
}
