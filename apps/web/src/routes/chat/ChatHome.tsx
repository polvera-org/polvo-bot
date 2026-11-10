import { SuggestionChip, useToast } from "@polvo/ui";
import { GitPullRequest, Newspaper, ShieldCheck, Users, type LucideIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { useAgents, useMe, useStartSession, type Agent } from "../../api";
import { chattable, pickAgent, readPickedAgent, rememberPickedAgent } from "../../lib/agents";
import { useActiveSpaceId } from "../../state/activeSpace";
import { AgentPicker } from "./AgentPicker";
import { Composer, type ComposerHandle } from "./Composer";

import "./chat.css";

/** Starter prompts. Clicking fills the composer; each one exercises a demo script on the mock. */
export const STARTERS: { icon: LucideIcon; text: string }[] = [
  { icon: GitPullRequest, text: "Fix the date formatting bug and add a test" },
  { icon: ShieldCheck, text: "Install the dependencies and run the test suite" },
  { icon: Users, text: "Ask the researcher what changed in agent tooling this week" },
  { icon: Newspaper, text: "Summarise what happened in this space yesterday" },
];

function greeting(now: Date): string {
  const h = now.getHours();
  if (h < 5) return "Good evening";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

/** Route `/`: greeting, composer with the agent picker, starter prompts. */
export function ChatHome() {
  const me = useMe().data;
  const navigate = useNavigate();
  const toast = useToast();
  const start = useStartSession();
  const composer = useRef<ComposerHandle>(null);
  const [draft, setDraft] = useState("");
  const agent = useNewChatAgent();

  async function onSend(text: string) {
    if (!agent.current) return;
    try {
      const { session } = await start.mutateAsync({ text, agentId: agent.current.id });
      void navigate(`/chat/${session.id}`);
    } catch (err) {
      toast.toast({ title: "Couldn't start the chat. Try again.", variant: "danger" });
      throw err;
    }
  }

  const firstName = me?.name.trim().split(/\s+/)[0];

  return (
    <section className="chat-home polvo-scroll">
      <div className="chat-home__head">
        <h1 className="chat-home__title">
          {greeting(new Date())}
          {firstName ? `, ${firstName}` : ""}
        </h1>
        <p className="chat-home__subtitle">
          {agent.current
            ? "Pick an agent and tell it what to do."
            : agent.loading
              ? " "
              : "No agent can chat in this space yet. Add one under Agents."}
        </p>
      </div>
      <div className="chat-home__composer">
        <Composer
          ref={composer}
          autoFocus
          onSend={onSend}
          onDraftChange={setDraft}
          disabled={agent.loading || !agent.current}
          placeholder={`Ask ${agent.current?.name ?? "an agent"} to do something…`}
          composerStart={
            agent.current ? (
              <AgentPicker
                agents={agent.options}
                value={agent.current}
                onChange={agent.pick}
                disabled={start.isPending}
              />
            ) : null
          }
        />
      </div>
      {draft.trim() === "" ? (
        <ul className="chat-home__starters" aria-label="Ideas to get started">
          {STARTERS.map(({ icon: Icon, text }) => (
            <li key={text}>
              <SuggestionChip icon={<Icon />} onClick={() => composer.current?.fill(text)}>
                {text}
              </SuggestionChip>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** The agent a new chat goes to: the one last picked in this space while it can chat, else the first. */
function useNewChatAgent(): {
  options: Agent[];
  current: Agent | undefined;
  loading: boolean;
  pick: (agent: Agent) => void;
} {
  const spaceId = useActiveSpaceId();
  const { data: agents, isPending } = useAgents();
  const [picked, setPicked] = useState<{ spaceId: string | null; id: string } | null>(null);
  const pickedId = picked?.spaceId === spaceId ? picked.id : readPickedAgent(spaceId);
  const options = useMemo(() => chattable(agents ?? []), [agents]);
  return {
    options,
    current: pickAgent(options, pickedId),
    loading: spaceId !== null && isPending,
    pick: (a) => {
      setPicked({ spaceId, id: a.id });
      rememberPickedAgent(spaceId, a.id);
    },
  };
}
