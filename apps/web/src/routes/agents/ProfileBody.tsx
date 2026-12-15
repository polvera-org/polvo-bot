import { BookOpenIcon } from "@phosphor-icons/react/dist/csr/BookOpen";
import { CheckCircleIcon } from "@phosphor-icons/react/dist/csr/CheckCircle";
import { CircleDashedIcon } from "@phosphor-icons/react/dist/csr/CircleDashed";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { StopCircleIcon } from "@phosphor-icons/react/dist/csr/StopCircle";
import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/csr/TreeStructure";
import { XCircleIcon } from "@phosphor-icons/react/dist/csr/XCircle";
import {
  AgentAvatar,
  Banner,
  Button,
  Icon,
  Markdown,
  NavRow,
  RowGroup,
  Sheet,
  type IconGlyph,
} from "@polvo/ui";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

import type { Agent, Thread } from "../../api";
import type { AgentProfileData } from "../../api/agentProfile";
import { LinkRow } from "../../components/LinkRow";
import { agentSeed } from "../../lib/agents";
import { chatTime } from "../../lib/dates";
import { useMessageAgent } from "../../lib/messageAgent";
import { skillTitle } from "../../lib/skills";
import { catalogPath, listingPath } from "../market/lib";
import { MemorySection } from "./MemorySection";
import {
  accessSentences,
  nearLimit,
  OUTCOME_WORDS,
  spendLine,
  spendShare,
  thinksWithLine,
} from "./profileText";

const SHOWN = 5;

/** Everything under the hero: what it can do, may touch, who it works with, what it cost and did. */
export function ProfileBody({
  agent,
  profile,
  thread,
}: {
  agent: Agent;
  profile: AgentProfileData;
  thread: Thread | undefined;
}) {
  const navigate = useNavigate();
  const chat = useMessageAgent();
  const [allSkills, setAllSkills] = useState(false);
  const [allWork, setAllWork] = useState(false);
  const [reading, setReading] = useState(false);

  const skills = allSkills ? profile.skills : profile.skills.slice(0, SHOWN);
  const work = allWork ? profile.recentWork : profile.recentWork.slice(0, SHOWN);
  const share = spendShare(profile.spend);
  const near = nearLimit(profile.spend);
  const source = profile.source;

  return (
    <>
      <section className="agents-group" aria-labelledby="ap-skills">
        <h2 className="agents-group__title" id="ap-skills">
          What it knows how to do
        </h2>
        {skills.length > 0 ? (
          <RowGroup>
            {skills.map((s) => (
              <LinkRow
                key={s.id}
                to={`/skills/${s.id}`}
                icon={<Icon icon={SparkleIcon} />}
                label={skillTitle(s.name)}
                description={s.summary}
              />
            ))}
          </RowGroup>
        ) : (
          <div className="agent-block">
            <p className="agent-block__none">
              No skills yet. It works from its instructions alone.
            </p>
            <div>
              <Button onClick={() => void navigate(`/agents/${agent.id}/edit?focus=skills`)}>
                Give it a skill
              </Button>
            </div>
          </div>
        )}
        {profile.skills.length > SHOWN ? (
          <div>
            <Button variant="ghost" size="sm" onClick={() => setAllSkills((v) => !v)}>
              {allSkills ? "Show fewer" : `Show all ${profile.skills.length}`}
            </Button>
          </div>
        ) : null}
      </section>

      <section className="agents-group" aria-labelledby="ap-access">
        <h2 className="agents-group__title" id="ap-access">
          What it may touch
        </h2>
        <ul className="agent-facts">
          {accessSentences(profile.access).map((line) => (
            <li key={line} className="agent-facts__item">
              {line}
            </li>
          ))}
        </ul>
      </section>

      <section className="agents-group" aria-labelledby="ap-others">
        <h2 className="agents-group__title" id="ap-others">
          Working with others
        </h2>
        <div className="agent-block">
          <People
            title={`${agent.name} can ask`}
            none="Nobody. It works on its own."
            people={profile.canAsk}
          />
          <People
            title={`Who can ask ${agent.name}`}
            none={
              agent.directChat
                ? "No other agent. You talk to it in your chats."
                : "No other agent yet, so nobody gives it work."
            }
            people={profile.askedBy}
          />
        </div>
        <RowGroup>
          <LinkRow
            to={`/team?agent=${agent.id}`}
            icon={<Icon icon={TreeStructureIcon} />}
            label="Change who asks whom"
            description="Open the team and choose its helpers"
          />
        </RowGroup>
      </section>

      <section className="agents-group" aria-labelledby="ap-spend">
        <h2 className="agents-group__title" id="ap-spend">
          Spending this week
        </h2>
        <div className="agent-block agent-spend">
          <p className="agent-spend__line">{spendLine(profile.spend)}</p>
          {share !== null ? (
            <div
              className="agent-spend__track"
              role="progressbar"
              aria-label="Share of its weekly limit used"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(share * 100)}
            >
              <div
                className={`agent-spend__fill${near ? " agent-spend__fill--near" : ""}`}
                style={{ width: `${Math.max(2, Math.round(share * 100))}%` }}
              />
            </div>
          ) : null}
          {near ? (
            <p className="agent-spend__warn">Close to its limit. It will stop and ask you.</p>
          ) : null}
        </div>
      </section>

      <section className="agents-group" aria-labelledby="ap-work">
        <h2 className="agents-group__title" id="ap-work">
          What it did lately
        </h2>
        {work.length > 0 ? (
          <RowGroup>
            {work.map((w) => (
              <WorkRow key={w.id} item={w} thread={thread} />
            ))}
          </RowGroup>
        ) : (
          <div className="agent-block">
            <p className="agent-block__none">Nothing yet. Say hello and give it something to do.</p>
            {agent.directChat ? (
              <div>
                <Button disabled={chat.pending} onClick={() => chat.message(agent.id)}>
                  Say hello
                </Button>
              </div>
            ) : null}
          </div>
        )}
        {profile.recentWork.length > SHOWN ? (
          <div>
            <Button variant="ghost" size="sm" onClick={() => setAllWork((v) => !v)}>
              {allWork ? "Show fewer" : `Show all ${profile.recentWork.length}`}
            </Button>
          </div>
        ) : null}
      </section>

      <MemorySection agentId={agent.id} />

      <section className="agents-group" aria-labelledby="ap-setup">
        <h2 className="agents-group__title" id="ap-setup">
          How it is set up
        </h2>
        {source.updateAvailable ? (
          <Banner
            tone="info"
            title="An update is available."
            action={
              <Button
                size="sm"
                onClick={() =>
                  void navigate(source.entryId ? listingPath(source.entryId) : catalogPath("agent"))
                }
              >
                See what changed
              </Button>
            }
          >
            {source.updateNote ?? "The ready-made version has changed."}
          </Banner>
        ) : null}
        <div className="agent-block">
          <p className="agent-quiet">{thinksWithLine(profile.thinksWith)}</p>
          <p className="agent-quiet">
            {source.kind === "marketplace"
              ? `From the marketplace${source.version ? `, version ${source.version}` : ""}${
                  source.edited ? ". You have changed it since" : ""
                }.`
              : "Made by you."}
          </p>
        </div>
        <RowGroup>
          <LinkRow
            to={`/agents/${agent.id}/edit`}
            icon={<Icon icon={PencilSimpleIcon} />}
            label="Edit"
            description="Change its name, job, skills and permissions"
          />
          {/* A button row, not a link: it opens a sheet over this page. */}
          <NavRow
            icon={<Icon icon={BookOpenIcon} />}
            label="Read its instructions"
            description="What it is told before every task"
            onClick={() => setReading(true)}
          />
          {source.kind === "marketplace" ? (
            <LinkRow
              to={source.entryId ? listingPath(source.entryId) : catalogPath("agent")}
              icon={<Icon icon={StorefrontIcon} />}
              label="See it in the marketplace"
              description="Where this agent came from"
            />
          ) : null}
        </RowGroup>
      </section>

      <Sheet
        open={reading}
        onClose={() => setReading(false)}
        title={`${agent.name}'s instructions`}
        description="What it is told before every task. Change them in the editor."
        footer={
          <>
            <Button variant="ghost" onClick={() => setReading(false)}>
              Close
            </Button>
            <Button
              variant="primary"
              onClick={() => void navigate(`/agents/${agent.id}/edit?focus=instructions`)}
            >
              Edit instructions
            </Button>
          </>
        }
      >
        <div className="agent-instructions polvo-scroll">
          {agent.instructions.trim() ? (
            <Markdown topHeading={3}>{agent.instructions}</Markdown>
          ) : (
            <p className="agent-block__none">No instructions written yet.</p>
          )}
        </div>
      </Sheet>
    </>
  );
}

function People({
  title,
  none,
  people,
}: {
  title: string;
  none: string;
  people: AgentProfileData["canAsk"];
}) {
  return (
    <div>
      <h3 className="agent-subhead">{title}</h3>
      {people.length === 0 ? (
        <p className="agent-block__none">{none}</p>
      ) : (
        <ul className="agent-people">
          {people.map((p) => (
            <li key={p.id}>
              <Link to={`/agents/${p.id}`} className="agent-person" title={p.job}>
                <AgentAvatar seed={agentSeed(p)} size="sm" />
                <span>{p.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function WorkRow({
  item,
  thread,
}: {
  item: AgentProfileData["recentWork"][number];
  thread: Thread | undefined;
}) {
  const label = `${OUTCOME_WORDS[item.outcome]} · ${chatTime(item.at)}`;
  // How it ended, as a mark on the row; the words next to it say the same.
  const icon = (
    <Icon
      icon={OUTCOME_ICON[item.outcome]}
      className={item.outcome === "failed" ? "agent-work__mark--failed" : undefined}
    />
  );
  if (thread)
    return <LinkRow to={`/chat/${thread.id}`} icon={icon} label={item.title} description={label} />;
  return <NavRow icon={icon} label={item.title} description={label} />;
}

const OUTCOME_ICON: Record<AgentProfileData["recentWork"][number]["outcome"], IconGlyph> = {
  done: CheckCircleIcon,
  failed: XCircleIcon,
  stopped: StopCircleIcon,
  working: CircleDashedIcon,
  waiting: HandPalmIcon,
};
