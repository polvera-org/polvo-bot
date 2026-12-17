import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { StarIcon } from "@phosphor-icons/react/dist/csr/Star";
import {
  AgentAvatar,
  Banner,
  Button,
  Icon,
  IconButton,
  ListGroup,
  ListRow,
  SkeletonList,
} from "@polvo/ui";

import { isAgentChat, useAgentChatChoices, useThreads, type Agent, type Thread } from "../../api";
import { agentSeed } from "../../lib/agents";
import { chatTime } from "../../lib/dates";
import { markdownToPlain } from "../../lib/plainText";
import { leavesOf, type TabLayout } from "./tree";
import { useStageLayout } from "./usePanes";
import { useStage } from "./useStage";

/**
 * The contents open in the tab that holds pane `leafId` (its group): the picker leaves them out,
 * as a chat is open once per group (#799). Empty when no tab holds that pane.
 */
export function contentsOfGroup(layout: TabLayout, leafId: string): Set<string> {
  const tab = layout.tabs.find((t) => leavesOf(t.root).some((l) => l.id === leafId));
  return new Set(tab ? leavesOf(tab.root).flatMap((l) => (l.c === null ? [] : [l.c])) : []);
}

/**
 * The agent's chats the picker lists: its open, ordinary chats (`isAgentChat`), the main chat first
 * (the chat list always carries it; the agent's page may not reach it), then the others newest
 * first as the server gave them, none twice, none open in this group (`taken`).
 */
export function pickerChats(
  agentId: string,
  listed: readonly Thread[],
  page: readonly Thread[],
  taken: ReadonlySet<string>,
): Thread[] {
  const own = (t: Thread) => t.agentId === agentId && isAgentChat(t) && !taken.has(t.id);
  const main = listed.find((t) => own(t) && t.isDefault !== false);
  const rest = page.filter((t) => own(t) && t.id !== main?.id && t.isDefault === false);
  return [...(main ? [main] : []), ...rest];
}

/**
 * An empty pane's second step (#799): one agent's chats not open in this group yet. A chat opens
 * in this pane, staying where else it is open. Back returns to the team, creating nothing.
 */
export function ChatPicker({
  agent,
  leafId,
  onBack,
}: {
  agent: Agent;
  leafId: string;
  onBack: () => void;
}) {
  const { open } = useStage();
  const taken = contentsOfGroup(useStageLayout(), leafId);
  const threads = useThreads();
  const choices = useAgentChatChoices(agent.id);
  const chats = pickerChats(agent.id, threads.data ?? [], choices.data?.items ?? [], taken);
  return (
    <section className="pane-picker polvo-scroll" aria-label={`Open a chat with ${agent.name}`}>
      <div className="pane-picker__head">
        <IconButton
          size="sm"
          icon={<Icon icon={ArrowLeftIcon} />}
          aria-label="Back to the team"
          onClick={onBack}
        />
        <AgentAvatar seed={agentSeed(agent)} size="sm" />
        <h2 className="pane-picker__title">{agent.name}</h2>
      </div>
      {choices.isPending ? (
        <SkeletonList label="Loading chats" rows={3} />
      ) : choices.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load these chats."
          action={
            <Button size="sm" onClick={() => void choices.refetch()}>
              Try again
            </Button>
          }
        />
      ) : chats.length === 0 ? (
        <p className="pane-picker__none">
          {taken.size > 0
            ? `Every chat with ${agent.name} is open in this group already.`
            : `No chats with ${agent.name} yet.`}
        </p>
      ) : (
        <ListGroup aria-label={`Chats with ${agent.name}`} sticky={false}>
          {chats.map((t) => {
            const main = t.isDefault !== false;
            const preview = t.lastMessage
              ? markdownToPlain(t.lastMessage.text)
              : "Nothing said yet";
            return (
              <ListRow
                key={t.id}
                leading={<Icon icon={main ? StarIcon : ChatCircleIcon} />}
                title={main ? `${t.title} (main chat)` : t.title}
                subtitle={t.lastMessage ? `${chatTime(t.lastMessage.at)} · ${preview}` : preview}
                onClick={() => open(t.id, "here", leafId, { keep: true })}
              />
            );
          })}
        </ListGroup>
      )}
    </section>
  );
}
