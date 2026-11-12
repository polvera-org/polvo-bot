import { ChatTextIcon } from "@phosphor-icons/react/dist/csr/ChatText";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { Button, EmptyState, Icon, RowGroup } from "@polvo/ui";
import { useNavigate } from "react-router";

import {
  useAgents,
  usePages,
  usePublishRequests,
  useSkills,
  useThreads,
  type Agent,
  type Page,
  type PublishRequest,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { writeDraft } from "../chat/drafts";
import { isPageSkill, NEW_PAGE_STARTER, openRequest, pageBuilders } from "./lib";
import { PageRow } from "./PageRow";
import "./pages.css";

/**
 * Route `/pages`: what agents built and what is live. There is no "new page" here: an agent makes
 * a page in a chat, so the empty state sends the owner to one.
 */
export function PagesPage() {
  const pages = usePages();
  const requests = usePublishRequests(pages.isSuccess);
  const agents = useAgents().data ?? [];
  return (
    <PageScaffold
      title="Pages"
      description="Web pages your agents built. Nobody but you can see a page until you publish it."
    >
      <QueryView
        query={pages}
        label="pages"
        empty={{ title: "No pages yet" }}
        isEmpty={() => false}
      >
        {(list) =>
          list.length === 0 ? (
            <NoPages />
          ) : (
            <PageList list={list} agents={agents} requests={requests.pending} />
          )
        }
      </QueryView>
    </PageScaffold>
  );
}

function PageList({
  list,
  agents,
  requests,
}: {
  list: Page[];
  agents: Agent[];
  requests: PublishRequest[];
}) {
  const live = list.filter((p) => p.status === "live");
  const rest = list.filter((p) => p.status !== "live");
  const row = (p: Page) => (
    <PageRow
      key={p.id}
      page={p}
      maker={agents.find((a) => a.id === p.madeBy?.agentId) ?? null}
      waiting={openRequest(requests, p) !== null}
    />
  );
  return (
    <div className="pg-list">
      {live.length > 0 ? (
        <RowGroup title="Live now" aside={live.length}>
          {live.map(row)}
        </RowGroup>
      ) : null}
      {rest.length > 0 ? (
        <RowGroup
          title={live.length > 0 ? "Not live" : "Not published"}
          aside={rest.length}
          note="Only you can see these."
        >
          {rest.map(row)}
        </RowGroup>
      ) : null}
    </div>
  );
}

/**
 * Nothing yet. Pages come from agents, so the way forward is a chat: with the agent that has the
 * page-building skill when there is one, else to where the skill is.
 */
function NoPages() {
  const navigate = useNavigate();
  const agents = useAgents();
  const skills = useSkills();
  const threads = useThreads();
  const builders = pageBuilders(agents.data ?? [], skills.data ?? []);
  const builder = builders[0] ?? null;
  const thread = builder ? (threads.data ?? []).find((t) => t.agentId === builder.id && t.isDefault !== false) : undefined;
  const skill = (skills.data ?? []).find(isPageSkill);

  const ask = () => {
    if (!thread) return;
    writeDraft(thread.id, NEW_PAGE_STARTER);
    void navigate(`/chat/${thread.id}`);
  };

  return (
    <EmptyState
      icon={<Icon icon={GlobeIcon} size={40} weight="regular" />}
      title="No pages yet"
      description={
        thread && builder
          ? "Agents make pages, in a chat. Ask one for a small site and it shows up here, ready for you to look at and publish."
          : "Agents make pages, in a chat, with a skill that teaches them how. Give one agent that skill and ask it for a small site."
      }
      action={
        thread && builder ? (
          /* asking an agent is a conversation: sky, not ink */
          <Button variant="sky" leadingIcon={<Icon icon={ChatTextIcon} />} onClick={ask}>
            Ask {builder.name} to make one
          </Button>
        ) : skill ? (
          <Button
            variant="primary"
            leadingIcon={<Icon icon={SparkleIcon} />}
            onClick={() => void navigate(`/skills/${skill.id}`)}
          >
            Give an agent the page skill
          </Button>
        ) : (
          <Button
            variant="primary"
            leadingIcon={<Icon icon={StorefrontIcon} />}
            onClick={() => void navigate("/market")}
          >
            Find a page skill
          </Button>
        )
      }
    />
  );
}
