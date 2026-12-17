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
  Textarea,
  useToast,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";

import {
  ApiError,
  createThread,
  deleteThread,
  isAgentChat,
  sendThreadMessage,
  useAgentChatChoices,
  useInvalidateSpace,
  useThreads,
  type Agent,
  type Thread,
} from "../../api";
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

/** What starting a chat calls: the API in the app, fakes in tests. */
export interface StartChatDeps {
  create: (agentId: string) => Promise<{ id: string }>;
  send: (threadId: string, text: string) => Promise<unknown>;
  remove: (threadId: string) => Promise<unknown>;
}

/** Why a chat did not start. `left`: the empty chat a failed cleanup left behind, else null. */
export class StartChatError extends Error {
  override name = "StartChatError";
  constructor(
    message: string,
    readonly left: string | null,
    override readonly cause: unknown,
  ) {
    super(message);
  }
}

/** What `startChat` made: the chat, and `unsure` when its first message may not have gone. */
export interface StartedChat {
  id: string;
  unsure: string | null;
}

/** Said when a send failed in a way that may have stored it (no answer, 5xx). */
const UNSURE =
  "Couldn't tell whether your message was sent. The new chat is open: check it before sending again.";

/**
 * A new chat with `agentId` and its first message, or nothing (#799): the API has no call that
 * does both. A send the server refused for sure (a 4xx) deletes the chat again, and the error says
 * why (a 409 with the server's words: a paused agent). A send that may have been stored and its
 * run started (no answer, a 5xx, anything else) keeps the chat: it resolves with `unsure` set, so
 * the chat opens and the owner checks it before sending again. Rejects with a `StartChatError`;
 * when the delete fails too, the error names the empty chat left (`left`), never left silently.
 */
export async function startChat(
  deps: StartChatDeps,
  agentId: string,
  text: string,
): Promise<StartedChat> {
  let id: string;
  try {
    ({ id } = await deps.create(agentId));
  } catch (err) {
    throw new StartChatError(
      "Couldn't start a chat. Your message is still here; try again.",
      null,
      err,
    );
  }
  try {
    await deps.send(id, text);
    return { id, unsure: null };
  } catch (err) {
    const refused = err instanceof ApiError && err.status >= 400 && err.status < 500;
    if (!refused) return { id, unsure: UNSURE };
    try {
      await deps.remove(id);
    } catch {
      throw new StartChatError(
        "Couldn't send it, and the new empty chat couldn't be removed. It is in the agent's chats; delete it there or write in it.",
        id,
        err,
      );
    }
    throw new StartChatError(
      err.status === 409 && err.message
        ? `${err.message.replace(/\.?$/, ".")} No chat was made; your message is still here.`
        : "Couldn't send it, so no chat was made. Your message is still here; try again.",
      null,
      err,
    );
  }
}

/**
 * An empty pane's second step (#799): one agent's chats not open in this group yet, and a box for
 * a new one. A chat opens in this pane, staying where else it is open. Back returns to the team,
 * creating nothing.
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
      <NewChatBox agent={agent} leafId={leafId} />
    </section>
  );
}

const API: StartChatDeps = {
  create: (agentId) => createThread(agentId),
  send: (id, text) => sendThreadMessage(id, text),
  remove: deleteThread,
};

/**
 * The picker's box for a new chat: nothing is made until its first message is sent (`startChat`),
 * then the new chat opens in this pane (in a tab of its own when the pane was filled meanwhile).
 * A failure keeps the text and says what happened.
 */
function NewChatBox({ agent, leafId }: { agent: Agent; leafId: string }) {
  const { open } = useStage();
  const { toast } = useToast();
  const invalidate = useInvalidateSpace();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    setError(null);
    try {
      const { id, unsure } = await startChat(API, agent.id, message);
      void invalidate("threads");
      // The pane may have been filled while the message was on its way: then a tab of its own.
      open(id, "here", leafId, { keep: true, ifEmpty: true });
      if (unsure) toast({ id: "pane-new-chat-unsure", title: unsure, variant: "warning" });
    } catch (err) {
      if (err instanceof StartChatError && err.left !== null) void invalidate("threads");
      setError(err instanceof StartChatError ? err.message : "Couldn't start a chat. Try again.");
      setSending(false);
    }
  };
  return (
    <form className="pane-picker__new" onSubmit={(e) => void send(e)}>
      <Textarea
        label={`New chat with ${agent.name}`}
        placeholder="Write the first message"
        rows={2}
        value={text}
        disabled={sending}
        error={error ?? undefined}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <Button type="submit" size="sm" disabled={sending || !text.trim()}>
        {sending ? "Starting…" : "Start chat"}
      </Button>
    </form>
  );
}
