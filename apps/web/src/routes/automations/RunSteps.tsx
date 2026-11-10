// The steps of one run, in order. A step is a line you can open: closed it says how it went, how
// long it took and what it cost; open it shows what it made, in words first.
import type { AutomationNode, NodeRunDto } from "@polvo/shared";
import { Button, Markdown } from "@polvo/ui";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";

import { StepGlyph, useAutomationContext } from "./parts";
import { stepSummary, referenceNamer } from "./editor/model/words";
import { costWords, durationWords, isChoice, readOutput, stepStateWords, troubleOf } from "./words";

const tone = (n: NodeRunDto) =>
  n.status === "failed"
    ? isChoice(n)
      ? "neutral"
      : "danger"
    : n.status === "succeeded"
      ? "success"
      : n.status === "running"
        ? n.waitingFor === "approval"
          ? "warning"
          : "accent"
        : "neutral";

function Result({ step, node }: { step: NodeRunDto; node: AutomationNode | undefined }) {
  const [raw, setRaw] = useState(false);
  const out = readOutput(step.output);
  const trouble = step.status === "failed" ? troubleOf(step, node) : null;
  const question =
    step.status === "running" && step.waitingFor === "approval" ? step.summary : null;
  const nothing = !out.text && out.facts.length === 0 && !trouble && !question;

  return (
    <div className="auto-result">
      {question ? (
        <>
          <p className="auto-result__label">It asks</p>
          <div className="auto-result__text">
            <Markdown compact>{question}</Markdown>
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
            <Markdown compact>{out.text}</Markdown>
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

/** One step of a run: a line that opens. */
export function StepItem({
  step,
  node,
  startOpen,
}: {
  step: NodeRunDto;
  node: AutomationNode | undefined;
  startOpen: boolean;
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
  const glyphState =
    step.status === "running"
      ? step.waitingFor === "approval"
        ? "waiting"
        : "working"
      : step.status === "failed" && !isChoice(step)
        ? "error"
        : "idle";
  const summary =
    step.status === "succeeded" && step.summary
      ? step.summary
      : node && cx.catalog && step.status === "pending"
        ? stepSummary(
            node,
            cx.catalog,
            cx.names,
            referenceNamer({ nodes: [node], edges: [] }, cx.catalog, cx.names),
          )
        : null;
  const label = node?.label ?? "A step that has since been removed";

  return (
    <div className="auto-step" data-status={step.status} data-open={open || undefined}>
      <button
        type="button"
        className="auto-step__head"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((v) => !v)}
      >
        <StepGlyph look={look} agent={agent} state={glyphState} />
        <span className="auto-step__text">
          <span className="auto-step__title">{label}</span>
          <span className="auto-step__meta" data-tone={tone(step)}>
            <span className="auto-step__state">{state}</span>
            {took ? <span>{took}</span> : null}
            {cost ? <span>{cost}</span> : null}
          </span>
          {summary ? <span className="auto-step__summary">{summary}</span> : null}
        </span>
        <ChevronDown className="auto-step__chevron" aria-hidden />
      </button>
      {open ? (
        <div id={panel} className="auto-step__panel">
          <Result step={step} node={node} />
        </div>
      ) : null}
    </div>
  );
}
