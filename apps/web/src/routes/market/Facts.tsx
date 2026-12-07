import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { MAIN_AGENT_REF } from "@polvo/shared";
import { AgentAvatar, Badge, Icon, Markdown } from "@polvo/ui";

import { useAgents, useSpaceSettings, type MarketContent, type MarketEntry } from "../../api";
import { Disclosure } from "../../components/Disclosure";
import { agentSeed } from "../../lib/agents";
import { triggerGlyph } from "./EntryMark";
import { docBody, limitsLine, orderedSteps, traitChips } from "./lib";

type Of<K extends MarketContent["kind"]> = Extract<MarketContent, { kind: K }>;

/** What the listing says about the thing itself, by kind. */
export function Facts({ entry, content }: { entry: MarketEntry; content: MarketContent }) {
  if (content.kind === "agent") return <AgentFacts entry={entry} content={content} />;
  if (content.kind === "skill") return <SkillFacts content={content} />;
  return <RoutineFacts entry={entry} content={content} />;
}

function AgentFacts({ entry, content }: { entry: MarketEntry; content: Of<"agent"> }) {
  const chips = [...traitChips(entry.traits), ...(entry.traits?.expertise ?? [])];
  const limits = limitsLine(entry);
  return (
    <>
      <section className="mk-section" aria-labelledby="mk-like">
        <h2 id="mk-like" className="mk-h2">
          What {entry.name} is like
        </h2>
        <ul className="mk-chips">
          {chips.map((c) => (
            <li key={c}>
              <Badge>{c}</Badge>
            </li>
          ))}
        </ul>
        {limits ? <p className="mk-muted">{limits}</p> : null}
      </section>
      {content.firstMessage ? (
        <section className="mk-section" aria-labelledby="mk-first">
          <h2 id="mk-first" className="mk-h2">
            A good first thing to say
          </h2>
          <blockquote className="mk-quote">{content.firstMessage}</blockquote>
        </section>
      ) : null}
      <Disclosure summary={`Read ${entry.name}'s instructions`}>
        <div className="mk-doc mk-doc--aside">
          <Markdown compact topHeading={3}>
            {docBody(content.instructions)}
          </Markdown>
        </div>
      </Disclosure>
    </>
  );
}

function SkillFacts({ content }: { content: Of<"skill"> }) {
  return (
    <>
      <div className="mk-glance">
        <p className="mk-glance__label">An agent sees this line first</p>
        <p className="mk-glance__line">{content.description}</p>
      </div>
      <section className="mk-section" aria-label="The skill">
        <div className="mk-doc">
          <Markdown topHeading={2}>{docBody(content.body)}</Markdown>
        </div>
      </section>
    </>
  );
}

/** What starts it, from the trigger step's type. */
const triggerOf = (type: string) =>
  type === "core.schedule" ? "schedule" : type === "core.manual" ? "manual" : "event";

/** What a step does, in a few words, from its type (and who it asks). */
function stepWords(type: string, agentName: string | null): string | null {
  if (type === "core.prompt_agent") return agentName ? `Asks ${agentName}` : "Asks an agent";
  if (type === "core.send_message") return "Posts it in this routine's thread";
  if (type === "core.manual") return "Starts when you press Run";
  if (type === "core.schedule") return "Starts on a schedule";
  return null;
}

function RoutineFacts({ entry, content }: { entry: MarketEntry; content: Of<"automation"> }) {
  const steps = orderedSteps(content.nodes, content.edges);
  // A step that asks the main agent asks this space's, whoever it is when it runs.
  const mainAgentId = useSpaceSettings().data?.mainAgentId ?? null;
  const main = (useAgents().data ?? []).find((a) => a.id === mainAgentId);
  return (
    <>
      {entry.whenOn ? (
        <section className="mk-section" aria-labelledby="mk-when">
          <h2 id="mk-when" className="mk-h2">
            When it is on
          </h2>
          <p className="mk-when">{entry.whenOn}</p>
        </section>
      ) : null}
      <section className="mk-section" aria-labelledby="mk-steps">
        <h2 id="mk-steps" className="mk-h2">
          Its steps
        </h2>
        <ol className="mk-steps" aria-label="Steps in order">
          {steps.map((n, i) => {
            const key = typeof n.config.agentId === "string" ? n.config.agentId : null;
            const asksMain = key === MAIN_AGENT_REF;
            const agent = asksMain
              ? main
                ? { name: main.name, avatarSeed: agentSeed(main) }
                : null
              : key
                ? (content.agents.find((a) => a.entryId === key) ?? null)
                : null;
            const words = asksMain
              ? main
                ? `Asks ${main.name}, your main agent`
                : "Asks your main agent"
              : stepWords(n.type, agent?.name ?? null);
            return (
              <li key={n.id} className="mk-step" data-kind={n.kind}>
                <span className="mk-step__mark" aria-hidden>
                  {agent ? (
                    // the step asks an agent: that agent, in its own look
                    <AgentAvatar seed={agent.avatarSeed} size={28} />
                  ) : (
                    <Icon
                      size={20}
                      icon={
                        n.kind === "trigger"
                          ? triggerGlyph(triggerOf(n.type))
                          : i === steps.length - 1 && n.type === "core.send_message"
                            ? ChatCircleIcon
                            : SparkleIcon
                      }
                    />
                  )}
                </span>
                <span className="mk-step__text">
                  <span className="mk-step__label">{n.label}</span>
                  {words ? <span className="mk-step__words">{words}</span> : null}
                </span>
              </li>
            );
          })}
        </ol>
        <p className="mk-muted">
          This is only a picture. You can change the steps after you add it.
        </p>
      </section>
    </>
  );
}
