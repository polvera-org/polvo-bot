// A step's settings, beside the flow on a wide screen and full screen on a phone. The form is
// drawn from the step type's `configSchema` and its field hints; rare settings sit under
// "Advanced", and each problem shows on the field it is about.
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import type { AutomationNode, GraphIssue, JsonSchema } from "@polvo/shared";
import {
  Banner,
  Button,
  Card,
  Icon,
  Input,
  Select,
  SidePanel,
  StatusPill,
  Switch,
} from "@polvo/ui";
import type { ReactNode } from "react";

import { Disclosure } from "../../../components/Disclosure";
import { useEditor, type EditorApi } from "./context";
import {
  AgentPicker,
  ChatPicker,
  LimitField,
  LinesField,
  OptionalPicker,
  RefText,
  ScheduleField,
} from "./fields";
import { nodeById } from "./model/graph";
import { OP_NEEDS_RIGHT, asksFirst, autoLabel, isAutoLabel, opWord } from "./model/words";
import { StepIcon, runTone, runWords } from "./StepCard";

/** The owner's words for settings the catalog names for engineers. */
const FIELD_WORDS: Record<string, Record<string, { label: string; hint?: string }>> = {
  "core.prompt_agent": {
    agentId: { label: "Who to ask" },
    prompt: { label: "What to ask", hint: "Insert results of earlier steps where they belong." },
    workspaceId: {
      label: "Folder",
      hint: "A folder or code project the agent may work in.",
    },
    thread: { label: "Where the conversation goes" },
    threadId: { label: "Chat", hint: "Each run posts its turn in this chat." },
    harness: {
      label: "Program it thinks with",
      hint: "Like Claude Code or Cursor. Leave empty for the agent's own.",
    },
    model: { label: "Model", hint: "Leave empty for the agent's own choice." },
  },
  "core.send_message": {
    text: { label: "Message", hint: "Posted in this automation's chat." },
    sessionId: {
      label: "Post in another conversation",
      hint: "Leave empty for this automation's chat.",
    },
  },
  "core.wait_approval": {
    summary: { label: "What to ask you", hint: "You see this with Yes and No buttons." },
    timeoutHours: {
      label: "Wait at most (hours)",
      hint: "After this the run stops there. Usually 24.",
    },
  },
  "core.branch": {
    left: { label: "Check", hint: "Usually a result of an earlier step." },
    op: { label: "Is it…" },
    right: { label: "Compare with" },
  },
  "core.call_tool": {
    tool: { label: "Tool" },
  },
  "slack.message": {
    place: { label: "Channel", hint: "Leave empty for any channel polvo is in." },
    contains: { label: "Only messages containing", hint: "Leave empty for every message." },
  },
  "slack.send": {
    place: { label: "Channel", hint: "Like #shop." },
    text: { label: "Message" },
    conversationKey: { label: "Reply in thread", hint: "Leave empty for a new message." },
  },
};
const ENUM_WORDS: Record<string, Record<string, string>> = {
  thread: {
    separate: "Its own conversation, opened from the run",
    agent: "My main chat with this agent",
    chat: "Another chat of mine with this agent",
  },
};
const WIDE_TEXT = new Set(["prompt", "text", "summary"]);

type Prop = JsonSchema & {
  type?: string;
  title?: string;
  description?: string;
  widget?: string;
  advanced?: boolean;
  /** `widget: "limit"`: the number's label; `examples[0]` is filled in when switched on. */
  limitLabel?: string;
  examples?: unknown[];
  minimum?: number;
  maximum?: number;
  enum?: string[];
  anyOf?: JsonSchema[];
  /** What the step does when the field is left out (a switch that is on unless turned off). */
  default?: unknown;
};
const propsOf = (schema: JsonSchema) =>
  Object.entries((schema.properties ?? {}) as Record<string, Prop>);
/** A switch reads as its schema's default while the field is left out. */
const isOn = (value: unknown, p: Prop): boolean =>
  value === true || (value === undefined && p.default === true);
const typeOf = (p: Prop): string | undefined =>
  p.type ?? p.anyOf?.map((a) => (a as Prop).type).find((t) => t !== undefined && t !== "null");

/** Problems with an issue `field`, read in plain words. */
export function issueText(issue: GraphIssue, api: Pick<EditorApi, "names">): string {
  return issue.message.replace(/\{\{[^}]*\}\}/g, (raw) => {
    const name = api.names.nameOf(raw);
    return name ? `“${name}”` : raw;
  });
}

export function StepPanel({ id, onClose }: { id: string | null; onClose: () => void }) {
  const api = useEditor();
  const node = id ? nodeById(api.graph, id) : undefined;
  if (!node) return null;
  const info = api.catalog.nodeTypes.find((t) => t.type === node.type);
  const trigger = node.kind === "trigger";
  const outward = asksFirst(node, api.catalog);
  const r = api.stepRun(node.id);

  return (
    <SidePanel
      open
      onClose={onClose}
      title={node.label || "Step"}
      subtitle={
        info ? (trigger ? "How it starts" : info.description) : "A step this space does not have"
      }
      icon={<StepIcon node={node} />}
      backLabel="Back to the flow"
      closeLabel="Close step settings"
      className="aed-panel"
      footer={
        <div className="aed-panel__foot">
          {!trigger ? (
            <Button
              variant="ghost"
              tone="subtle"
              leadingIcon={<Icon icon={TrashIcon} />}
              onClick={() => api.remove(node.id)}
            >
              Remove step
            </Button>
          ) : null}
          {/* Save, in the footer, is the screen's one ink button; this only closes the panel. */}
          <Button onClick={onClose}>Done</Button>
        </div>
      }
    >
      <div className="aed-panel__body">
        {r ? <RunResult nodeId={node.id} /> : null}
        {outward ? (
          <Banner tone="info" icon={<Icon icon={HandPalmIcon} />} title="Asks you first">
            This step reaches outside polvo, so each run waits for your yes before it does it.
          </Banner>
        ) : null}
        <StepForm node={node} />
        {!trigger && node.type !== "core.wait_approval" && !outward ? (
          <OkBefore node={node} />
        ) : null}
      </div>
    </SidePanel>
  );
}

function OkBefore({ node }: { node: AutomationNode }) {
  const api = useEditor();
  const before = api.graph.edges
    .filter((e) => e.target === node.id)
    .map((e) => nodeById(api.graph, e.source))
    .some((n) => n?.type === "core.wait_approval");
  if (before) return <p className="aed-muted">It waits for your OK before this step.</p>;
  return (
    <Button
      variant="secondary"
      leadingIcon={<Icon icon={HandPalmIcon} />}
      disabled={api.full}
      onClick={() => api.okBefore(node.id)}
    >
      Wait for my OK before this
    </Button>
  );
}

function RunResult({ nodeId }: { nodeId: string }) {
  const api = useEditor();
  const r = api.stepRun(nodeId)!;
  const words = runWords(r);
  const asking = r.status === "waiting" && r.waitingFor === "approval";
  return (
    <section className="aed-result" aria-label="This run">
      <p>
        <StatusPill tone={runTone(r)}>{words}</StatusPill>
      </p>
      {r.summary ? <p className="aed-result__summary">{r.summary}</p> : null}
      {r.error ? <p className="aed-error">{r.error}</p> : null}
      {r.output !== undefined && r.output !== null ? (
        <Disclosure summary="See what it made">
          <pre className="aed-result__out polvo-scroll">{JSON.stringify(r.output, null, 2)}</pre>
        </Disclosure>
      ) : null}
      {asking ? (
        /* The yes and the no: a plain consent card, no character on it. */
        <Card variant="consent" className="aed-decide">
          <Button variant="primary" onClick={() => api.decide(nodeId, "approve")}>
            Yes, go on
          </Button>
          <Button variant="secondary" onClick={() => api.decide(nodeId, "deny")}>
            No, stop here
          </Button>
        </Card>
      ) : null}
    </section>
  );
}

/** The settings themselves, from the step type's schema. */
export function StepForm({ node }: { node: AutomationNode }) {
  const api = useEditor();
  const info = api.catalog.nodeTypes.find((t) => t.type === node.type);
  const issues = api.issuesOf(node.id);
  const errorFor = (path: string) => {
    const hit = issues.find((i) => i.field === path || i.field?.startsWith(`${path}.`));
    return hit ? issueText(hit, api) : undefined;
  };
  const general = issues.filter((i) => !i.field);
  const options = api.refOptions(node.id);

  const setConfig = (config: Record<string, unknown>, key: string) => {
    const follows = isAutoLabel(node, api.catalog, api.agentNames);
    const label = follows
      ? autoLabel({ type: node.type, config }, api.catalog, api.agentNames)
      : node.label;
    api.change(node.id, { config, label }, `${node.id}.${key}`);
  };
  const setField = (key: string, value: unknown) => {
    const next = { ...node.config };
    if (value === undefined || value === null || value === "") delete next[key];
    else next[key] = value;
    // A picked chat is one agent's, and only counts for "Another chat": it goes with either.
    if (
      node.type === "core.prompt_agent" &&
      (key === "agentId" || (key === "thread" && value !== "chat"))
    )
      delete next.threadId;
    // Keep required strings present as "" so the check names them.
    if ((value === "" || value === undefined) && requiredOf(info?.configSchema).includes(key))
      next[key] = "";
    setConfig(next, key);
  };

  if (!info) {
    return (
      <Banner tone="warning" title="This space can't run this step">
        Its plugin is off or gone. Switch the plugin back on, or remove the step.
      </Banner>
    );
  }

  const fields: { key: string; el: ReactNode; advanced: boolean }[] = [];
  for (const [key, prop] of propsOf(info.configSchema)) {
    const el = renderField(node, key, prop, setField, setConfig, errorFor, options, api);
    if (el !== null) fields.push({ key, el, advanced: prop.advanced === true });
  }
  const basic = fields.filter((f) => !f.advanced);
  const advanced = fields.filter((f) => f.advanced);
  const follows = isAutoLabel(node, api.catalog, api.agentNames);

  return (
    <div className="aed-form">
      {general.map((i, n) => (
        <p
          key={n}
          className={i.severity === "error" ? "aed-error" : "aed-warn"}
          role={i.severity === "error" ? "alert" : undefined}
        >
          {issueText(i, api)}
        </p>
      ))}
      {basic.length === 0 && node.kind === "trigger" ? (
        <p className="aed-muted">Nothing to set. It starts when you press Run it now.</p>
      ) : null}
      {basic.map((f) => (
        <div key={f.key}>{f.el}</div>
      ))}
      <Input
        label="Step name"
        hint={follows ? "Follows the settings until you name it." : "Shown on the flow."}
        value={node.label}
        onChange={(e) => api.change(node.id, { label: e.target.value }, `${node.id}.label`)}
        onBlur={() => {
          if (!node.label.trim())
            api.change(node.id, { label: autoLabel(node, api.catalog, api.agentNames) });
        }}
      />
      {advanced.length > 0 ? (
        <Disclosure summary="Advanced" defaultOpen={advanced.some((f) => errorFor(f.key))}>
          <div className="aed-form">
            {advanced.map((f) => (
              <div key={f.key}>{f.el}</div>
            ))}
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}

const requiredOf = (schema: JsonSchema | undefined) => (schema?.required ?? []) as string[];

function renderField(
  node: AutomationNode,
  key: string,
  prop: Prop,
  setField: (key: string, value: unknown) => void,
  setConfig: (config: Record<string, unknown>, key: string) => void,
  errorFor: (path: string) => string | undefined,
  options: ReturnType<EditorApi["refOptions"]>,
  api: EditorApi,
): ReactNode {
  const words = FIELD_WORDS[node.type]?.[key];
  const label = words?.label ?? prop.title ?? key;
  const hint = words?.hint ?? prop.description;
  const value = node.config[key];
  const str = typeof value === "string" ? value : "";
  const error = errorFor(key);

  if (
    node.type === "core.branch" &&
    key === "right" &&
    !OP_NEEDS_RIGHT.includes(String(node.config.op))
  )
    return null;

  switch (prop.widget) {
    case "agent":
      return (
        <AgentPicker
          label={label}
          agents={api.agents}
          value={str}
          onChange={(v) => setField(key, v)}
          error={error}
        />
      );
    case "chat":
      // Only for "Another chat of mine": the other choices need no chat.
      if (node.config.thread !== "chat") return null;
      return (
        <ChatPicker
          label={label}
          hint={hint}
          agentId={typeof node.config.agentId === "string" ? node.config.agentId : ""}
          value={str}
          onChange={(v) => setField(key, v)}
          error={error}
        />
      );
    case "workspace":
      return (
        <OptionalPicker
          label={label}
          hint={hint}
          error={error}
          value={str}
          noneLabel="The agent's usual one"
          options={api.workspaces.map((w) => ({ value: w.id, label: w.name }))}
          onChange={(v) => setField(key, v)}
        />
      );
    case "schedule":
      return (
        <ScheduleField
          value={str}
          onChange={(v) => setField(key, v)}
          error={error}
          timeZone={api.catalog.timeZone}
        />
      );
    case "tool":
      return (
        <Select
          label={label}
          error={error}
          value={str}
          placeholder="Pick a tool"
          options={api.catalog.tools.map((t) => ({ value: t.name, label: t.title }))}
          onChange={(v) => setConfig({ ...node.config, tool: v, input: {} }, key)}
        />
      );
    case "tool_input":
      return (
        <ToolInput
          node={node}
          setConfig={setConfig}
          errorFor={errorFor}
          options={options}
          api={api}
        />
      );
    case "limit": {
      const suggested = prop.examples?.[0];
      return (
        <LimitField
          label={label}
          hint={hint}
          numberLabel={prop.limitLabel ?? label}
          suggested={typeof suggested === "number" ? suggested : (prop.minimum ?? 0)}
          min={prop.minimum}
          max={prop.maximum}
          value={typeof value === "number" ? value : undefined}
          error={error}
          onChange={(v) => setField(key, v)}
        />
      );
    }
    case "lines":
      return (
        <LinesField
          label={label}
          hint={hint}
          error={error}
          value={Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []}
          onChange={(v) => setField(key, v)}
        />
      );
    case "harness":
    case "model":
      return (
        <Input
          label={label}
          hint={hint}
          error={error}
          value={str}
          onChange={(e) => setField(key, e.target.value)}
        />
      );
    default:
      break;
  }
  if (prop.enum) {
    const enumWords = ENUM_WORDS[key];
    return (
      <Select
        label={label}
        hint={key === "op" ? undefined : hint}
        error={error}
        value={str}
        placeholder="Pick one"
        options={prop.enum.map((v) => ({
          value: v,
          label: key === "op" ? opWord(v) : (enumWords?.[v] ?? v),
        }))}
        onChange={(v) => setField(key, v)}
      />
    );
  }
  const t = typeOf(prop);
  if (t === "number" || t === "integer")
    return (
      <Input
        label={label}
        hint={hint}
        error={error}
        type="number"
        inputMode="numeric"
        value={typeof value === "number" ? String(value) : ""}
        onChange={(e) => setField(key, e.target.value === "" ? undefined : Number(e.target.value))}
      />
    );
  if (t === "boolean")
    return (
      <Switch
        label={label}
        description={hint}
        checked={isOn(value, prop)}
        onCheckedChange={(v) => setField(key, v)}
      />
    );
  return (
    <RefText
      label={label}
      hint={hint}
      error={error}
      value={str}
      onChange={(v) => setField(key, v)}
      multiline={prop.widget === "textarea" || WIDE_TEXT.has(key)}
      options={options}
      names={api.names}
    />
  );
}

/** The chosen tool's own inputs. */
function ToolInput({
  node,
  setConfig,
  errorFor,
  options,
  api,
}: {
  node: AutomationNode;
  setConfig: (config: Record<string, unknown>, key: string) => void;
  errorFor: (path: string) => string | undefined;
  options: ReturnType<EditorApi["refOptions"]>;
  api: EditorApi;
}) {
  const tool = api.catalog.tools.find((t) => t.name === node.config.tool);
  if (!tool) return null;
  const input = (node.config.input ?? {}) as Record<string, unknown>;
  const required = requiredOf(tool.inputSchema);
  const set = (key: string, value: unknown) => {
    const next = { ...input };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    setConfig({ ...node.config, input: next }, `input.${key}`);
  };
  const entries = propsOf(tool.inputSchema);
  if (entries.length === 0) return <p className="aed-muted">{tool.title} needs nothing more.</p>;
  return (
    <div className="aed-form">
      {entries.map(([key, prop]) => {
        const label = `${prop.title ?? humanKey(key)}${required.includes(key) ? "" : " (optional)"}`;
        const value = input[key];
        const error = errorFor(`input.${key}`);
        const t = typeOf(prop);
        if (prop.enum)
          return (
            <Select
              key={key}
              label={label}
              error={error}
              value={typeof value === "string" ? value : ""}
              options={prop.enum.map((v) => ({ value: v, label: v }))}
              onChange={(v) => set(key, v)}
            />
          );
        if (t === "integer" || t === "number")
          return (
            <Input
              key={key}
              label={label}
              hint={prop.description}
              error={error}
              type="number"
              value={typeof value === "number" ? String(value) : ""}
              onChange={(e) => set(key, e.target.value === "" ? undefined : Number(e.target.value))}
            />
          );
        if (t === "boolean")
          return (
            <Switch
              key={key}
              label={label}
              checked={isOn(value, prop)}
              onCheckedChange={(v) => set(key, v)}
            />
          );
        return (
          <RefText
            key={key}
            label={label}
            hint={prop.description}
            error={error}
            value={typeof value === "string" ? value : ""}
            onChange={(v) => set(key, v)}
            options={options}
            names={api.names}
          />
        );
      })}
    </div>
  );
}

const humanKey = (k: string) => {
  const s = k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
