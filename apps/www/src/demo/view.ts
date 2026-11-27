/*
 * The hero's simulated app, as plain data and pure functions: what the chat with Polvo shows at
 * each step of the job, which place is open, and the team as the job stands (the Overview's
 * chart). The components only draw what these say (AppDemo.tsx, shell.tsx, team-chart.tsx), so
 * the story can be tested without a clock or a browser.
 */
import type { PolvoExpression } from "@polvo/ui";

import type { CastId } from "../cast";
import { DEMO, DEMO_STEPS, OFFICE, type DemoStepId, type OfficeMember } from "../content";
import { reached } from "../lib/script";
import type { ApprovalState, StatusTone } from "../screen/parts";

export type HelperState = "idle" | "working" | "done";

export interface DemoView {
  /** The request is being typed into the composer. */
  typing: boolean;
  /** Your message is in the thread. */
  sent: boolean;
  /** The short "Thinking…" line. Only ever one step long. */
  thinking: boolean;
  plan: boolean;
  handoffs: boolean;
  scout: HelperState;
  pixel: HelperState;
  /** Pixel's helper: asked for the page's words once Scout is back. */
  quill: HelperState;
  approval: ApprovalState;
  result: boolean;
  polvo: PolvoExpression;
  status: string;
  tone: StatusTone;
}

export function demoView(step: DemoStepId): DemoView {
  const at = (target: DemoStepId) => reached(DEMO_STEPS, step, target);
  const approval: ApprovalState = at("allowed")
    ? "yes"
    : step === "tap"
      ? "pressed"
      : step === "ask"
        ? "waiting"
        : "none";
  const scout: HelperState = at("scout") ? "done" : at("handoff") ? "working" : "idle";
  const pixel: HelperState = at("allowed") ? "done" : at("handoff") ? "working" : "idle";
  const quill: HelperState = at("ask") ? "done" : at("scout") ? "working" : "idle";

  let polvo: PolvoExpression = "idle";
  let status: string = DEMO.leadIdle;
  let tone: StatusTone = "plain";
  switch (step) {
    case "sent":
      [polvo, status, tone] = ["thinking", DEMO.thinking, "working"];
      break;
    case "plan":
      [polvo, status, tone] = ["talking", DEMO.writing, "working"];
      break;
    case "handoff":
      [polvo, status, tone] = ["working", DEMO.waitingScout, "working"];
      break;
    case "scout":
      [polvo, status, tone] = ["working", DEMO.waitingPixel, "working"];
      break;
    case "ask":
    case "tap":
      [polvo, status, tone] = ["needs", DEMO.needs, "needs"];
      break;
    case "allowed":
      [polvo, status, tone] = ["talking", DEMO.writing, "working"];
      break;
    case "result":
      polvo = "done";
      break;
    default:
      break;
  }

  return {
    typing: step === "typing",
    sent: at("sent"),
    thinking: step === "sent",
    plan: at("plan"),
    handoffs: at("handoff"),
    scout,
    pixel,
    quill,
    approval,
    result: at("result"),
    polvo,
    status,
    tone,
  };
}

/** Which place the first fold shows at each step while the job plays by itself. */
export function demoPlace(step: DemoStepId): "chats" | "overview" {
  /* it opens on the overview, and comes back to watch the team work */
  return step === "rest" || step === "handoff" || step === "scout" ? "overview" : "chats";
}

/* ------------------------------------------------------------------ */
/* Overview: the team, as the job stands                               */
/* ------------------------------------------------------------------ */

export type OfficeState = "idle" | "working" | "needs" | "done" | "failed" | "paused";

export interface OfficeAgentView extends OfficeMember {
  name: string;
  state: OfficeState;
  /** One line of what it does now. */
  line: string;
  /** Who it works for, while it works for another agent. */
  forWhom: CastId | null;
}

export interface OfficeLine {
  from: CastId;
  to: CastId;
  /** Work is on this line right now. */
  inUse: boolean;
}

/** Plain data, so the app can feed the same chart from its own team later. */
export interface OfficeView {
  agents: readonly OfficeAgentView[];
  lines: readonly OfficeLine[];
  asks: readonly { who: CastId; action: string; summary: string }[];
}

/** Which row each agent is on: 1 for the lead, one more for each asker above it. */
export function officeTiers(
  lines: readonly Pick<OfficeLine, "from" | "to">[],
): Map<CastId, number> {
  const tiers = new Map<CastId, number>();
  const tierOf = (who: CastId): number => {
    const known = tiers.get(who);
    if (known) return known;
    const above = lines.filter((line) => line.to === who).map((line) => tierOf(line.from));
    const tier = above.length ? Math.max(...above) + 1 : 1;
    tiers.set(who, tier);
    return tier;
  };
  for (const line of lines) {
    tierOf(line.from);
    tierOf(line.to);
  }
  return tiers;
}

export function officeView(view: DemoView): OfficeView {
  const helpers = {
    scout: { state: view.scout, words: DEMO.scout },
    pixel: { state: view.pixel, words: DEMO.pixel },
    quill: { state: view.quill, words: DEMO.quill },
  };
  const lead: OfficeState =
    view.tone === "needs"
      ? "needs"
      : view.tone === "working"
        ? "working"
        : view.result
          ? "done"
          : "idle";
  const leadLine =
    lead === "needs"
      ? DEMO.approval.action
      : lead === "working"
        ? view.status
        : lead === "done"
          ? DEMO.leadDone
          : DEMO.leadIdle;
  const agents = OFFICE.members.map((member): OfficeAgentView => {
    if (member.who === "polvo") {
      return {
        ...member,
        name: DEMO.lead,
        state: lead,
        line: leadLine,
        forWhom: null,
      };
    }
    if (member.who === "juno") {
      const juno = DEMO.others[0];
      return {
        ...member,
        name: juno.name,
        state: "idle",
        line: juno.preview,
        forWhom: null,
      };
    }
    const { state, words } = helpers[member.who];
    const asker = OFFICE.edges.find(([, to]) => to === member.who)![0];
    return {
      ...member,
      name: words.name,
      state,
      line: state === "working" ? words.task : state === "done" ? words.done : words.idle,
      forWhom: state === "working" ? asker : null,
    };
  });
  const lines = OFFICE.edges.map(([from, to]): OfficeLine => {
    const state = to === "juno" ? "idle" : helpers[to].state;
    return { from, to, inUse: state === "working" };
  });
  const asks =
    view.approval === "waiting" || view.approval === "pressed"
      ? [{ who: "polvo" as const, action: DEMO.approval.action, summary: DEMO.approval.summary }]
      : [];
  return { agents, lines, asks };
}
