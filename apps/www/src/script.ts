/*
 * The scripted scenes on the page, as plain data and pure functions: what is on screen at each
 * step of a loop. The components only draw what these say, so the story can be tested without a
 * clock or a browser.
 *
 * A scene never rests on "thinking": every step has a length, and the last one is the result.
 */
import type { PolvoExpression } from "@polvo/ui";

import type { CastId } from "./cast";
import {
  DEMO,
  DEMO_STEPS,
  OFFICE,
  ORG_STEPS,
  PHONE,
  PHONE_STEPS,
  type DemoStepId,
  type OfficeMember,
  type OrgStepId,
  type PhoneStepId,
} from "./content";

export interface ScriptStep<Id extends string = string> {
  id: Id;
  seconds: number;
}

/** Where a loop is: which step, and how many times it has gone round. */
export interface ScriptAt {
  index: number;
  round: number;
}

export const SCRIPT_START: ScriptAt = { index: 0, round: 0 };

export function scriptNext(at: ScriptAt, length: number): ScriptAt {
  if (length <= 0) return SCRIPT_START;
  return at.index + 1 >= length
    ? { index: 0, round: at.round + 1 }
    : { index: at.index + 1, round: at.round };
}

/** How long one pass of the loop takes, in seconds. */
export function scriptSeconds(steps: readonly ScriptStep[]): number {
  return steps.reduce((sum, step) => sum + step.seconds, 0);
}

/** True once the loop has got to `target` (and until it starts over). */
export function reached<Id extends string>(
  steps: readonly ScriptStep<Id>[],
  current: Id,
  target: Id,
): boolean {
  const order = steps.map((step) => step.id);
  return order.indexOf(current) >= order.indexOf(target) && order.includes(target);
}

/** Which labelled beat a step belongs to: the last beat the loop has reached, or -1. */
export function beatAt<Id extends string>(
  steps: readonly ScriptStep<Id>[],
  beats: readonly { from: string }[],
  current: Id,
): number {
  let at = -1;
  beats.forEach((beat, i) => {
    if (reached(steps, current, beat.from as Id)) at = i;
  });
  return at;
}

/* ------------------------------------------------------------------ */
/* The first fold: one job in the desktop app                          */
/* ------------------------------------------------------------------ */

export type HelperState = "idle" | "working" | "done";
export type ApprovalState = "none" | "waiting" | "pressed" | "yes";
export type StatusTone = "plain" | "working" | "needs";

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
  /* it opens on the office, and comes back to watch the team work */
  return step === "rest" || step === "handoff" || step === "scout" ? "overview" : "chats";
}

/* ------------------------------------------------------------------ */
/* Overview: the office under the water, as the job stands             */
/* ------------------------------------------------------------------ */

export type OfficeState = "idle" | "working" | "needs" | "done" | "failed" | "paused";

export interface OfficeAgentView extends OfficeMember {
  name: string;
  state: OfficeState;
  /** One line of what it does now. */
  line: string;
  /** Who it works for, while it works for another agent. */
  forWhom: CastId | null;
  /** While it works: the steps of its run so far, oldest first. The picture tails them. */
  steps: readonly string[];
}

export interface OfficeLine {
  from: CastId;
  to: CastId;
  inUse: boolean;
  /** Work going down the line, or a result coming back up. */
  packet: "none" | "down" | "up";
}

/** Plain data, so the app can feed the same picture from its own office later. */
export interface OfficeView {
  agents: readonly OfficeAgentView[];
  lines: readonly OfficeLine[];
  asks: readonly { who: CastId; action: string; summary: string }[];
}

/** How deep each agent swims: 1 for the lead, one more for each asker above it. */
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
        steps: lead === "working" ? OFFICE.steps.polvo : [],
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
        steps: [],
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
      steps: state === "working" ? OFFICE.steps[member.who] : [],
    };
  });
  const lines = OFFICE.edges.map(([from, to]): OfficeLine => {
    const state = to === "juno" ? "idle" : helpers[to].state;
    return {
      from,
      to,
      inUse: state === "working",
      packet: state === "working" ? "down" : state === "done" ? "up" : "none",
    };
  });
  const asks =
    view.approval === "waiting" || view.approval === "pressed"
      ? [{ who: "polvo" as const, action: DEMO.approval.action, summary: DEMO.approval.summary }]
      : [];
  return { agents, lines, asks };
}

/* ------------------------------------------------------------------ */
/* The phone: a Slack post, after your OK                              */
/* ------------------------------------------------------------------ */

export interface PhoneView {
  sent: boolean;
  draft: boolean;
  approval: ApprovalState;
  posted: boolean;
  quill: PolvoExpression;
  status: string;
  tone: StatusTone;
}

export function phoneView(step: PhoneStepId): PhoneView {
  const at = (target: PhoneStepId) => reached(PHONE_STEPS, step, target);
  const m = PHONE.mock;
  const approval: ApprovalState = at("posted")
    ? "yes"
    : step === "tap"
      ? "pressed"
      : step === "ask"
        ? "waiting"
        : "none";
  let quill: PolvoExpression = "idle";
  let status: string = m.idle;
  let tone: StatusTone = "plain";
  if (step === "you" || step === "draft") [quill, status, tone] = ["working", m.working, "working"];
  if (step === "ask" || step === "tap") [quill, status, tone] = ["needs", m.needs, "needs"];
  if (step === "posted") quill = "done";
  return {
    sent: at("you"),
    draft: at("draft"),
    approval,
    posted: at("posted"),
    quill,
    status,
    tone,
  };
}

/* ------------------------------------------------------------------ */
/* The team picture                                                    */
/* ------------------------------------------------------------------ */

export type OrgAgentId = Exclude<CastId, "polvo">;

/** Who gets the work on each pass. Polvo picks the agents the job needs, not all of them. */
export const ORG_ROUNDS: readonly (readonly OrgAgentId[])[] = [
  ["scout", "pixel"],
  ["juno", "quill"],
  ["scout", "quill"],
];

export type OrgPacket = "none" | "down" | "up";

export interface OrgView {
  /** The agents this pass of the loop hands work to. */
  busy: readonly OrgAgentId[];
  /** What travels on the line between you and Polvo. */
  ownerLine: OrgPacket;
  /** What travels on the curves to the busy agents. */
  curves: OrgPacket;
  polvo: PolvoExpression;
  /** The state of an agent that has work this pass. Everyone else is idle. */
  agent: PolvoExpression;
}

export function orgView(step: OrgStepId, round: number): OrgView {
  const busy = ORG_ROUNDS[((round % ORG_ROUNDS.length) + ORG_ROUNDS.length) % ORG_ROUNDS.length]!;
  const at = (target: OrgStepId) => reached(ORG_STEPS, step, target);
  let polvo: PolvoExpression = "idle";
  if (step === "ask") polvo = "thinking";
  if (step === "handoff") polvo = "talking";
  if (step === "work" || step === "report") polvo = "working";
  if (step === "answer") polvo = "talking";
  if (step === "hold") polvo = "done";
  let agent: PolvoExpression = "idle";
  if (at("handoff")) agent = "working";
  if (at("report")) agent = "done";
  return {
    busy,
    ownerLine: step === "ask" ? "down" : step === "answer" ? "up" : "none",
    curves: step === "handoff" ? "down" : step === "report" ? "up" : "none",
    polvo,
    agent,
  };
}
