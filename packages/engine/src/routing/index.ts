// The router hook. The engine does not import `@polvo/router`; the composition root wraps it in
// this interface and injects it. The engine asks once per segment, for its first prompt
// (CHAT-3), and never blocks a chat on the answer (CHAT-4): a hook that throws, or answers with
// something that is not a candidate, falls back to the agent's default. When the owner picked by
// hand (CHAT-7), or the run is a delegated child whose agent has its own harness set, the hook is
// not called at all.

import type { SpaceRef } from "@polvo/kernel";

export interface RouterCandidate {
  harness: string;
  /** Null: the harness's own default model. */
  model: string | null;
  harnessName: string;
  modelName: string | null;
  tier: "fast" | "balanced" | "deep" | null;
}

export interface RouterRequest {
  /** The first prompt of the segment, already redacted (CHAT-5). */
  prompt: string;
  agent: { name: string; description: string };
  /** Harnesses enabled in the space and the models each offers. Never empty. */
  candidates: RouterCandidate[];
  /** What is used when the router is skipped: the agent's default, else the first candidate. */
  fallback: RouterCandidate;
  hasAttachments: boolean;
}

export interface RouterPick {
  harness: string;
  model: string | null;
  source: "owner" | "router" | "fallback" | "agent_default";
  /** One line for the transcript. */
  reason: string;
  /** What the routing call cost. Recorded against the space (SAFE-8). */
  costMicrousd: number;
  /** Present when the router did not decide; becomes a `router_skipped` notice. */
  skipped?: { code: string; detail: string };
}

export interface RouterHook {
  pick(space: SpaceRef, request: RouterRequest): Promise<RouterPick>;
}
