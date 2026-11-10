// The steps of one run, in order, on the same thin line the automation is drawn with. A step is
// a line you can open: closed it shows who did it and how it went (an agent wears its state: working,
// done, failed, needs you), how long it took and what it cost; open it shows what it made, in
// words first.
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import type { AutomationNode, NodeRunDto } from "@polvo/shared";
import { Button, Icon, Markdown, StatusPill } from "@polvo/ui";
import { useId, useState } from "react";
import { Link } from "react-router";

import { markdownToPlain } from "../../lib/plainText";
import { StepGlyph, glyphStateOf, useAutomationContext } from "./parts";
import { stepSummary, referenceNamer } from "./editor/model/words";
import {
  STATUS_TONE,
  asksOwner,
  costWords,
  durationWords,
  isChoice,
  readOutput,
  stepStateWords,
  troubleOf,
} from "./words";

const tone = (n: NodeRunDto) =>
  n.status === "failed"
    ? isChoice(n)
      ? "neutral"
      : "danger"
    : n.status === "succeeded"
      ? "success"
      : asksOwner(n)
        ? "warning"
        : n.status === "running" || n.status === "waiting"
          ? "accent"
          : "neutral";

function Result({
  step,
  node,
  chatTo,
}: {
  step: NodeRunDto;
  node: AutomationNode | undefined;
  chatTo: string | null;
}) {
  const [raw, setRaw] = useState(false);
  const out = readOutput(step.output);
  const trouble = step.status === "failed" ? troubleOf(step, node) : null;
  const question = asksOwner(step) ? step.summary : null;
  const nothing = !out.text && out.facts.length === 0 && !trouble && !question;
  const agentStep = (node?.type ?? step.type) === "core.prompt_agent";

  return (
    <div className="auto-result">
      {question ? (
        <>
          <p className="auto-result__label">It asks</p>
          <div className="auto-result__text">
            <Markdown compact topHeading={3}>
              {question}
            </Markdown>
          </div>
        </>
      ) : null}
      {trouble ? (
        <>
          <p className="auto-result__label">What happened</p>
          <p className="auto-result__plain">{trouble.what}</p>
          {isChoice(step) ? null : (
            <>
              <p className="auto-result__label">What to do</p>
              <p className="auto-result__plain">{trouble.next}</p>
            </>
          )}
        </>
      ) : null}
      {out.text ? (
        <>
          <p className="auto-result__label">What it made</p>
          <div className="auto-result__text">
            <Markdown compact topHeading={3}>
              {out.text}
            </Markdown>
          </div>
        </>
      ) : null}
      {out.facts.length > 0 ? (
        <dl className="auto-result__facts">
          {out.facts.map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {nothing ? (
        <p className="auto-quiet">
          {step.status === "skipped"
            ? "It was left out of this run."
            : step.status === "pending"
              ? "It has not started."
              : "It made nothing to show."}
        </p>
      ) : null}
      {agentStep && chatTo && (step.sessionId || step.status === "succeeded") ? (
        <Link className="auto-result__chat polvo-link" to={chatTo}>
          {step.sessionId ? "Read the whole conversation" : "Open its chat"}
          <Icon icon={ArrowUpRightIcon} size={16} />
        </Link>
      ) : null}
      {out.raw ? (
        <>
          <Button variant="ghost" size="sm" onClick={() => setRaw((v) => !v)}>
            {raw ? "Hide the full result" : "Show the full result"}
          </Button>
          {raw ? <pre className="auto-result__raw polvo-scroll">{out.raw}</pre> : null}
        </>
      ) : null}
    </div>
  );
}

/** One step of a run: a line that opens. Render it inside `<ol className="auto-steps">`. */
export function StepItem({
  step,
  node,
  startOpen,
  threadId = null,
}: {
  step: NodeRunDto;
  node: AutomationNode | undefined;
  startOpen: boolean;
  /** The routine's thread in Chats, where an agent step's answer is posted. */
  threadId?: string | null;
}) {
  const cx = useAutomationContext();
  const [open, setOpen] = useState(startOpen);
  const panel = useId();
  const state = stepStateWords(step);
  const took = durationWords(step.startedAt, step.finishedAt);
  const cost = costWords(step.costMicrousd);
  const fallback = { type: "", config: {} };
  const look = cx.stepLookOf(node ?? fallback);
  const agent = node ? cx.agentOf(node) : undefined;
  const summary =
    step.status === "succeeded" && step.summary
      ? markdownToPlain(step.summary)
      : node && cx.catalog && step.status === "pending"
        ? stepSummary(
            node,
            cx.catalog,
            cx.names,
            referenceNamer({ nodes: [node], edges: [] }, cx.catalog, cx.names),
          )
        : null;
  const label =
    node?.label || step.label || (node ? "A step" : "A step that has since been removed");
  // The agent's own conversation when there is one, else the routine's thread.
  const chatTo = threadId
    ? step.sessionId
      ? `/chat/${threadId}/work/${step.sessionId}`
      : `/chat/${threadId}`
    : null;

  return (
    <li className="auto-step" data-status={step.status} data-open={open || undefined}>
      <button
        type="button"
        className="auto-step__head"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((v) => !v)}
      >
        <StepGlyph look={look} agent={agent} state={glyphStateOf(step)} />
        <span className="auto-step__text">
          <span className="auto-step__title">{label}</span>
          <span className="auto-step__meta">
            <StatusPill tone={STATUS_TONE[tone(step)]} icon={null}>
              {state}
            </StatusPill>
            {took ? <span>{took}</span> : null}
            {cost ? <span>{cost}</span> : null}
          </span>
          {summary ? <span className="auto-step__summary">{summary}</span> : null}
        </span>
        <Icon icon={CaretDownIcon} className="auto-step__chevron" />
      </button>
      {open ? (
        <div id={panel} className="auto-step__panel">
          <Result step={step} node={node} chatTo={chatTo} />
        </div>
      ) : null}
    </li>
  );
}
