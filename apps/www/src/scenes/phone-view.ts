/*
 * The phone scene, as plain data and a pure function: a Slack post, after your OK. PhoneDemo.tsx
 * only draws what this says.
 */
import type { PolvoExpression } from "@polvo/ui";

import { PHONE, PHONE_STEPS, type PhoneStepId } from "../content";
import { reached } from "../lib/script";
import type { ApprovalState, StatusTone } from "../screen/types";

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
