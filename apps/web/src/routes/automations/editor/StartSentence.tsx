// A new automation starts as one sentence: "When … ask … to …". That alone is a whole automation;
// the flow opens after it, to grow one step at a time. Ready-made ones are the other way in.
import { ArrowRightIcon } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import {
  Badge,
  Banner,
  Button,
  FormStack,
  Icon,
  Input,
  NavRow,
  RowGroup,
  Select,
  Switch,
  Textarea,
  useToast,
} from "@polvo/ui";
import { useState, type MouseEvent } from "react";
import { useNavigate } from "react-router";

import {
  ApiError,
  useBundledAutomations,
  useInstallBundledAutomation,
  type Agent,
  type EditorCatalog,
} from "../../../api";
import { AgentPicker, ScheduleField } from "./fields";
import type { Graph } from "./model/graph";
import {
  DEFAULT_AT,
  sentenceGraph,
  suggestName,
  triggerOptions,
  type Sentence,
} from "./model/steps";

export function StartSentence({
  catalog,
  agents,
  onStart,
}: {
  catalog: EditorCatalog;
  agents: Agent[];
  onStart: (graph: Graph, name: string) => void;
}) {
  const navigate = useNavigate();
  const triggers = triggerOptions(catalog);
  const [type, setType] = useState(triggers[0]?.type ?? "core.manual");
  const [at, setAt] = useState(DEFAULT_AT);
  const [place, setPlace] = useState("");
  const [agentId, setAgentId] = useState(agents.length === 1 ? agents[0]!.id : "");
  const [prompt, setPrompt] = useState("");
  const [tellMe, setTellMe] = useState(true);
  const [tried, setTried] = useState(false);
  const names = agents.map((a) => ({ id: a.id, name: a.name }));

  const config =
    type === "core.schedule"
      ? { at }
      : type === "slack.message" && place.trim()
        ? { place: place.trim() }
        : {};
  const sentence: Sentence = { trigger: { type, config }, agentId, prompt: prompt.trim(), tellMe };
  const problems = {
    agent: agentId ? undefined : "Pick who does it.",
    prompt: prompt.trim() ? undefined : "Say what to ask, in a sentence or two.",
  };

  const go = () => {
    setTried(true);
    if (problems.agent || problems.prompt) return;
    onStart(sentenceGraph(sentence, catalog, names), suggestName(sentence, names));
  };

  return (
    <div className="aed-start">
      <FormStack
        className="aed-sentence"
        aria-label="Say what it does"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <h2 className="aed-sentence__lead">When…</h2>
        <Select
          label="It starts"
          value={type}
          onChange={setType}
          options={triggers.map((t) => ({ value: t.type, label: t.label }))}
          hint={triggers.find((t) => t.type === type)?.hint}
        />
        {type === "core.schedule" ? (
          <ScheduleField value={at} onChange={setAt} timeZone={catalog.timeZone} />
        ) : null}
        {type === "slack.message" ? (
          <Input
            label="In which channel (optional)"
            hint="Leave empty for any channel polvo is in."
            placeholder="#shop"
            value={place}
            onChange={(e) => setPlace(e.target.value)}
          />
        ) : null}

        <h2 className="aed-sentence__lead">…do this</h2>
        {agents.length === 0 ? (
          <Banner
            tone="info"
            title="You need an agent first"
            action={
              <Button size="sm" onClick={() => void navigate("/agents/new")}>
                New agent
              </Button>
            }
          >
            An automation asks one of your agents to do the work.
          </Banner>
        ) : (
          <AgentPicker
            label="Ask"
            agents={agents}
            value={agentId}
            onChange={setAgentId}
            error={tried ? problems.agent : undefined}
          />
        )}
        <Textarea
          label="To"
          placeholder="Read yesterday's chats and write me three lines on what matters today."
          autosize
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          error={tried ? problems.prompt : undefined}
        />
        <Switch
          label="Send me the answer"
          description="Posted in this automation's chat when it is done."
          checked={tellMe}
          onCheckedChange={setTellMe}
        />
        <div className="aed-row">
          <Button type="submit" variant="sky" trailingIcon={<Icon icon={ArrowRightIcon} />}>
            Make it
          </Button>
        </div>
        <p className="aed-muted">
          You can add more steps after, check it, and run it once before switching it on.
        </p>
      </FormStack>

      <ReadyMade />
    </div>
  );
}

function ReadyMade() {
  const bundled = useBundledAutomations();
  const install = useInstallBundledAutomation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const items = bundled.data ?? [];
  if (items.length === 0) return null;

  // Entries with slots to fill are set up per repository, where the plugin's settings fill them.
  const setupPlace = (pluginId: string): string | null =>
    pluginId === "github" ? "/settings/github" : null;
  const shown = items.filter((b) => !b.needsSetup || b.installedId || setupPlace(b.pluginId));
  if (shown.length === 0) return null;

  const open = async (key: string, pluginId: string, installedId: string | null, name: string) => {
    if (installedId) {
      void navigate(`/automations/${installedId}/edit`);
      return;
    }
    setBusy(key);
    try {
      const made = await install.mutateAsync({ key, pluginId });
      void navigate(`/automations/${made.id}/edit`, { replace: true });
    } catch (err) {
      toast({
        title: `Couldn't add ${name}`,
        description: err instanceof ApiError ? err.message : "Try again in a moment.",
        variant: "danger",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <RowGroup
      title="Or start from a ready-made one"
      note="It is added switched off. Change anything, then switch it on."
      headingLevel={2}
    >
      {shown.map((b) => {
        const setup = !b.installedId && b.needsSetup ? setupPlace(b.pluginId) : null;
        return (
          <NavRow
            key={`${b.pluginId}/${b.key}`}
            icon={<Icon icon={SparkleIcon} />}
            label={b.name}
            description={setup ? `${b.summary} Set up per repository in the settings.` : b.summary}
            trailing={
              b.installedId ? (
                <Badge>Added</Badge>
              ) : busy === b.key ? (
                <Badge>Adding…</Badge>
              ) : undefined
            }
            disabled={busy !== null}
            {...(setup
              ? {
                  href: setup,
                  onClick: (e: MouseEvent<HTMLElement>) => {
                    e.preventDefault();
                    void navigate(setup);
                  },
                }
              : { onClick: () => void open(b.key, b.pluginId, b.installedId, b.name) })}
          />
        );
      })}
    </RowGroup>
  );
}
