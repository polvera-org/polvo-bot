import { ArchiveIcon } from "@phosphor-icons/react/dist/csr/Archive";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { StarIcon } from "@phosphor-icons/react/dist/csr/Star";
import {
  AgentAvatar,
  Banner,
  Button,
  EmptyState,
  Icon,
  IconButton,
  ListGroup,
  ListRow,
  Menu,
  MenuItem,
  SegmentedControl,
  SkeletonList,
  useToast,
} from "@polvo/ui";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  errorMessage,
  useAgents,
  useAgentThreads,
  useCreateThread,
  useEditThread,
  useThreads,
  type Thread,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { lookOf, UNKNOWN_AGENT } from "../../lib/agents";
import { chatTime } from "../../lib/dates";
import { markdownToPlain } from "../../lib/plainText";
import { RenameChat } from "./RenameChat";

import "./children.css";

/**
 * Route `/chats/:agentId`: every chat with one agent, newest first, a page at a time. The main
 * chat is first among them and cannot be renamed or archived; the others can. "Archived" shows
 * the ones put away (a lead's merged children are not listed: they live in the lead's chat).
 */
export function AgentChats() {
  const { agentId = "" } = useParams();
  const [shown, setShown] = useState<"open" | "archived">("open");
  const agents = useAgents();
  const agent = agents.data?.find((a) => a.id === agentId);
  const look = agent ? lookOf(agent) : UNKNOWN_AGENT;
  const chats = useAgentThreads(agentId, shown === "archived");
  const create = useCreateThread();
  const edit = useEditThread();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [renaming, setRenaming] = useState<Thread | null>(null);
  // Newest first, but the main chat leads: it is the one the agent's row opens. The server pages
  // by activity, so a quiet main chat may sit on a later page: it is taken from the chat list
  // (which always carries it) and kept out of the pages so it never shows twice.
  const threads = useThreads();
  const all = chats.data?.pages.flatMap((p) => p.items) ?? [];
  const main =
    shown === "open"
      ? (threads.data?.find((t) => t.agentId === agentId && t.isDefault !== false && !t.archived) ??
        all.find((t) => t.isDefault !== false))
      : undefined;
  const list = [...(main ? [main] : []), ...all.filter((t) => t.isDefault === false)];
  const fail = (err: unknown, fallback: string) =>
    toast({ title: errorMessage(err, fallback), variant: "danger" });

  const archive = (t: Thread, on: boolean) =>
    edit.mutate(
      { id: t.id, archived: on },
      {
        onSuccess: () => {
          // An archived chat's tab closes at the next read of the list (layout/panes/useStage.ts).
          toast({
            title: on ? `Archived "${t.title}"` : `"${t.title}" is back`,
            variant: "success",
          });
        },
        onError: (err) => fail(err, on ? "Couldn't archive it." : "Couldn't bring it back."),
      },
    );

  return (
    <PageScaffold
      title={agent ? `Chats with ${agent.name}` : "Chats"}
      back="/"
      media={<AgentAvatar seed={look.seed} size={40} />}
      primaryAction={{
        // Not plain "New chat": the top bar's "+" has that name and opens a menu of agents.
        label: agent ? `New chat with ${agent.name}` : "New chat",
        disabled: create.isPending || !agent,
        onClick: () =>
          create.mutate(
            { agentId },
            {
              onSuccess: (t) => void navigate(`/chat/${t.id}`),
              onError: (err) => fail(err, "Couldn't start a chat. Try again."),
            },
          ),
      }}
    >
      <div className="agent-chats">
        <SegmentedControl
          aria-label="Which chats"
          size="sm"
          value={shown}
          onValueChange={(v) => setShown(v === "archived" ? "archived" : "open")}
          options={[
            { value: "open", label: "Chats" },
            { value: "archived", label: "Archived" },
          ]}
        />
        {chats.isPending ? (
          <SkeletonList label="Loading chats" rows={5} />
        ) : chats.isError ? (
          <Banner
            tone="danger"
            title="Couldn't load these chats."
            action={
              <Button size="sm" onClick={() => void chats.refetch()}>
                Try again
              </Button>
            }
          />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<Icon icon={shown === "archived" ? ArchiveIcon : ChatCircleIcon} size={40} />}
            title={shown === "archived" ? "Nothing archived" : "No chats yet"}
            description={
              shown === "archived"
                ? "Chats you archive wait here. You can bring any of them back."
                : `Start a chat with ${look.name} for each thing you work on.`
            }
          />
        ) : (
          <ListGroup aria-label={shown === "archived" ? "Archived chats" : "Chats"} sticky={false}>
            {list.map((t) => {
              const main = t.isDefault !== false;
              const preview = t.lastMessage
                ? markdownToPlain(t.lastMessage.text)
                : "Nothing said yet";
              return (
                <ListRow
                  key={t.id}
                  data-testid="agent-chat"
                  leading={<Icon icon={main ? StarIcon : ChatCircleIcon} />}
                  title={main ? `${t.title} (main chat)` : t.title}
                  subtitle={t.lastMessage ? `${chatTime(t.lastMessage.at)} · ${preview}` : preview}
                  onClick={() => void navigate(`/chat/${t.id}`)}
                  trailing={
                    main ? undefined : (
                      <Menu
                        aria-label={`${t.title}: options`}
                        placement="bottom-end"
                        trigger={(p) => (
                          <IconButton
                            {...p}
                            size="sm"
                            icon={<Icon icon={DotsThreeIcon} />}
                            aria-label={`${t.title}: options`}
                          />
                        )}
                      >
                        {/* An archived chat takes no changes (409 `archived`): bring it back first. */}
                        {t.archived ? null : (
                          <MenuItem
                            icon={<Icon icon={PencilSimpleIcon} />}
                            onSelect={() => setRenaming(t)}
                          >
                            Rename…
                          </MenuItem>
                        )}
                        {t.archived ? (
                          <MenuItem
                            icon={<Icon icon={ArrowCounterClockwiseIcon} />}
                            onSelect={() => archive(t, false)}
                          >
                            Bring back
                          </MenuItem>
                        ) : (
                          <MenuItem
                            icon={<Icon icon={ArchiveIcon} />}
                            onSelect={() => archive(t, true)}
                          >
                            Archive
                          </MenuItem>
                        )}
                      </Menu>
                    )
                  }
                />
              );
            })}
          </ListGroup>
        )}
        {chats.hasNextPage ? (
          <div className="agent-chats__more">
            <Button
              variant="ghost"
              loading={chats.isFetchingNextPage}
              onClick={() => void chats.fetchNextPage()}
            >
              Show more
            </Button>
          </div>
        ) : null}
      </div>
      <RenameChat
        open={renaming !== null}
        title={renaming?.title ?? ""}
        busy={edit.isPending}
        onClose={() => setRenaming(null)}
        onRename={(title) =>
          renaming &&
          edit.mutate(
            { id: renaming.id, title },
            {
              onSuccess: () => setRenaming(null),
              onError: (err) => fail(err, "Couldn't rename it. Try again."),
            },
          )
        }
      />
    </PageScaffold>
  );
}
