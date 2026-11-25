import { ChatTextIcon } from "@phosphor-icons/react/dist/csr/ChatText";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { WifiSlashIcon } from "@phosphor-icons/react/dist/csr/WifiSlash";
import {
  ConfirmDialog,
  EmptyState,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  useToast,
} from "@polvo/ui";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  ApiError,
  useAgents,
  useAnswerPublish,
  useAskToPublish,
  useDeletePage,
  usePageDetail,
  usePublishRequests,
  useSkills,
  useThreads,
  useUnpublishPage,
  type Agent,
  type Page,
  type PageGet,
} from "../../api";
import { copyText } from "../../components/CopyLine";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { useMessageAgent } from "../../lib/messageAgent";
import { writeDraft } from "../chat/drafts";
import { changeStarter, nextVersion, openRequest, pageBuilders, recentDecline } from "./lib";
import { PagePreview } from "./PagePreview";
import { PublishSheet } from "./PublishSheet";
import { Status } from "./Status";
import { BuildProblems, Versions } from "./Versions";
import "./pages.css";

/** Route `/pages/:pageName`. */
export function PageDetail() {
  const { pageName = "" } = useParams();
  const navigate = useNavigate();
  const detail = usePageDetail(pageName);
  const gone = detail.error instanceof ApiError && detail.error.status === 404;
  const [asking, setAsking] = useState<Asking>(null);

  return (
    <PageScaffold
      title={detail.data?.page.title ?? "Page"}
      back="/pages"
      width="wide"
      actions={detail.data ? <PageMenu data={detail.data} onAsk={setAsking} /> : null}
    >
      {detail.data ? (
        <Confirms
          page={detail.data.page}
          count={detail.data.deployments.length}
          asking={asking}
          onClose={() => setAsking(null)}
          onDeleted={() => void navigate("/pages", { replace: true })}
        />
      ) : null}
      {gone ? (
        <EmptyState
          icon={<Icon icon={GlobeIcon} size={40} weight="regular" />}
          title="This page is gone"
          description="It was deleted, or it never existed. Pages your agents build are listed under Pages."
        />
      ) : (
        <QueryView
          query={detail}
          label="this page"
          empty={{ title: "This page is gone" }}
          isEmpty={() => false}
        >
          {(data) => <PageBody data={data} onAsk={setAsking} />}
        </QueryView>
      )}
    </PageScaffold>
  );
}

/** Who to talk to about this page, and the chat to do it in. */
/** Where to ask the maker: a chat it has, or (`threadId` null) its main chat, made when asked. */
interface MakerChat {
  agentId: string;
  threadId: string | null;
}

function useMaker(page: Page, data: PageGet) {
  const agents = useAgents().data ?? [];
  const skills = useSkills().data ?? [];
  const threads = useThreads().data ?? [];
  const newest = data.deployments[0];
  const made = page.madeBy ?? newest?.madeBy ?? null;
  const byId = (id: string | undefined): Agent | null => agents.find((a) => a.id === id) ?? null;
  // The agent that made it; when it is gone (or unknown), any agent that knows how to build pages.
  const agent = byId(made?.agentId) ?? pageBuilders(agents, skills)[0] ?? null;
  // The chat the page was made in, else the agent's main chat (made on first use if it has none).
  const threadId = agent
    ? ((agent.id === made?.agentId ? made.threadId : null) ??
      threads.find((t) => t.agentId === agent.id && t.isDefault !== false)?.id ??
      null)
    : null;
  // An agent only other agents ask has no main chat to make: then only a chat it already has.
  const thread: MakerChat | null =
    agent && (threadId || agent.directChat) ? { agentId: agent.id, threadId } : null;
  return { agents, agent, thread };
}

/** The two things that ask first. */
type Asking = "takedown" | "delete" | null;

function PageMenu({ data, onAsk }: { data: PageGet; onAsk: (a: Asking) => void }) {
  const { page } = data;
  const { agent, thread } = useMaker(page, data);
  const actions = useActions(page, data);
  return (
    <Menu
      aria-label="More about this page"
      trigger={(p) => <IconButton {...p} icon={<Icon icon={DotsThreeIcon} />} aria-label="More" />}
    >
      {thread ? (
        <MenuItem
          icon={<Icon icon={ChatTextIcon} />}
          onSelect={() => actions.askForChanges(thread)}
        >
          Ask {agent?.name ?? "an agent"} for changes
        </MenuItem>
      ) : null}
      {page.status === "live" ? (
        <MenuItem icon={<Icon icon={WifiSlashIcon} />} onSelect={() => onAsk("takedown")}>
          Take it down…
        </MenuItem>
      ) : null}
      {thread || page.status === "live" ? <MenuSeparator /> : null}
      <MenuItem icon={<Icon icon={TrashIcon} />} danger onSelect={() => onAsk("delete")}>
        Delete page…
      </MenuItem>
    </Menu>
  );
}

/** The two things that ask first because of what they end: the address, or the page itself. */
function Confirms({
  page,
  count,
  asking,
  onClose,
  onDeleted,
}: {
  page: Page;
  count: number;
  asking: Asking;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const unpublish = useUnpublishPage();
  const remove = useDeletePage();
  const { toast } = useToast();
  const fail = () =>
    toast({
      title: "That didn't work. Nothing changed.",
      description: "Try again.",
      variant: "danger",
    });
  return (
    <>
      <ConfirmDialog
        open={asking === "takedown"}
        onClose={onClose}
        title={`Take down "${page.title}"?`}
        description="Its address stops working right away. Nothing is deleted: every version stays here, and you can publish again whenever you like."
        confirmLabel="Take it down"
        cancelLabel="Keep it live"
        loading={unpublish.isPending}
        onConfirm={() =>
          unpublish.mutate(page.name, {
            onSuccess: () => {
              onClose();
              toast({ title: "Taken down. Nothing was deleted.", variant: "success" });
            },
            onError: fail,
          })
        }
      />
      <ConfirmDialog
        open={asking === "delete"}
        onClose={onClose}
        title={`Delete "${page.title}"?`}
        description={`This removes the page and ${
          count === 1 ? "its one version" : `all ${count} versions`
        } from this machine. ${
          page.status === "live" ? "Its address stops working. " : ""
        }It can't be undone.`}
        confirmLabel="Delete page"
        irreversible
        loading={remove.isPending}
        onConfirm={() =>
          remove.mutate(page.name, {
            onSuccess: () => {
              onClose();
              onDeleted();
              toast({ title: `Deleted "${page.title}"`, variant: "success" });
            },
            onError: fail,
          })
        }
      />
    </>
  );
}

function useActions(page: Page, data: PageGet) {
  const navigate = useNavigate();
  const chat = useMessageAgent();
  /** Open the maker's chat with `text` waiting in the composer; the owner finishes it. */
  const askIn = (to: MakerChat, text: string) => {
    if (to.threadId) {
      writeDraft(to.threadId, text);
      void navigate(`/chat/${to.threadId}`);
    } else chat.message(to.agentId, { before: (id) => writeDraft(id, text) });
  };
  return {
    /** Open the agent's chat with a start for the message; the owner finishes the sentence. */
    askForChanges(to: MakerChat) {
      askIn(to, changeStarter(page, data.page.latestVersion));
    },
    askToFix(to: MakerChat) {
      const issues = data.rejected?.issues.length ?? 0;
      askIn(
        to,
        `Your last build of "${page.title}" (${page.name}) was turned away with ${
          issues === 1 ? "a problem" : `${issues} problems`
        }, so nothing was saved. Please fix it and build again.`,
      );
    },
  };
}

function PageBody({ data, onAsk }: { data: PageGet; onAsk: (a: Asking) => void }) {
  const { page, deployments } = data;
  const { toast } = useToast();
  const requests = usePublishRequests(true);
  const ask = useAskToPublish();
  const answer = useAnswerPublish();
  const { agents, agent, thread } = useMaker(page, data);
  const actions = useActions(page, data);

  const [previewing, setPreviewing] = useState<number | null>(null);
  const [sheet, setSheet] = useState<{ version: number; approvalId: string } | null>(null);
  const [fresh, setFresh] = useState(false);
  const [busyVersion, setBusyVersion] = useState<number | null>(null);

  const offer = nextVersion(page);
  const open = openRequest(requests.pending, page);
  const declined = open ? null : recentDecline(requests.denied, page);
  const shown = previewing ?? offer ?? page.liveVersion ?? page.latestVersion;

  const publish = (version: number) => {
    // Asking twice about the same version reuses the question that is already open.
    if (open && open.version === version) {
      setSheet({ version, approvalId: open.approval.id });
      return;
    }
    setBusyVersion(version);
    ask.mutate(
      { name: page.name, version },
      {
        onSuccess: (approvalId) => setSheet({ version, approvalId }),
        onError: () =>
          toast({
            title: "Couldn't start publishing.",
            description: "Nothing changed. Try again.",
            variant: "danger",
          }),
        onSettled: () => setBusyVersion(null),
      },
    );
  };

  const copy = (url: string) => {
    // `copyText` answers false where the browser has no clipboard (a plain-http address on the
    // local network), so the owner is told instead of nothing happening.
    void copyText(url).then((ok) =>
      toast(
        ok
          ? { title: "Address copied", variant: "success" }
          : { title: "Couldn't copy. Select the address instead." },
      ),
    );
  };

  return (
    <div className="pg-page">
      <Status
        page={page}
        maker={agents.find((a) => a.id === page.madeBy?.agentId) ?? agent}
        offer={offer}
        waiting={
          open && open.version !== null
            ? {
                version: open.version,
                onReview: () =>
                  setSheet({ version: open.version ?? 0, approvalId: open.approval.id }),
                onDecline: () =>
                  answer.mutate(
                    {
                      name: page.name,
                      approvalId: open.approval.id,
                      decision: "deny",
                      ...(open.version ? { version: open.version } : {}),
                    },
                    {
                      onSuccess: () => toast({ title: "Not now, then. Nothing was published." }),
                      onError: () =>
                        toast({
                          title: "Couldn't save your answer. Try again.",
                          variant: "danger",
                        }),
                    },
                  ),
                declining: answer.isPending && answer.variables?.decision === "deny",
              }
            : null
        }
        declined={
          declined && declined.version !== null
            ? {
                version: declined.version,
                when: declined.approval.decidedAt ?? declined.approval.requestedAt,
              }
            : null
        }
        fresh={fresh}
        busy={busyVersion !== null && busyVersion === offer}
        onPublish={() => offer !== null && publish(offer)}
        onTakeDown={() => onAsk("takedown")}
        onAskChanges={thread ? () => actions.askForChanges(thread) : null}
        onCopy={copy}
      />

      {data.rejected ? (
        <BuildProblems
          rejected={data.rejected}
          makerName={
            agents.find((a) => a.id === data.rejected?.madeBy?.agentId)?.name ?? agent?.name ?? null
          }
          onAsk={thread ? () => actions.askToFix(thread) : null}
        />
      ) : null}

      {shown !== null && deployments.length > 0 ? (
        <PagePreview page={page} versions={deployments} version={shown} onVersion={setPreviewing} />
      ) : null}

      <Versions
        page={page}
        versions={deployments}
        agents={agents}
        primaryVersion={offer}
        busyVersion={busyVersion}
        onPublish={publish}
      />

      {sheet ? (
        <PublishSheet
          page={page}
          version={sheet.version}
          approvalId={sheet.approvalId}
          onClose={() => setSheet(null)}
          onPublished={() => {
            setFresh(true);
            toast({
              title: "It's live",
              description: "The new version is out.",
              variant: "success",
            });
          }}
        />
      ) : null}
    </div>
  );
}
