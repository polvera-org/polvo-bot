// Picking the harness and model for a segment's first run (CHAT-3 to CHAT-7). The pick is pinned
// on the session; follow-ups never route again. The chat never waits on a router that fails.
import { clip } from "@polvo/base";
import type { Harness, Logger, Registry, SpaceRef } from "@polvo/kernel";
import type { Agent } from "@polvo/db";
import type { PickedBy } from "@polvo/db";

import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import type { RouterCandidate, RouterHook } from "../routing/index.js";

export interface Pick {
  harness: string;
  model: string | null;
  source: PickedBy;
  reason: string;
  costMicrousd: number;
  skipped: { code: string; detail: string } | null;
}

async function candidatesOf(harnesses: Harness[]): Promise<RouterCandidate[]> {
  const out: RouterCandidate[] = [];
  for (const h of harnesses) {
    // ignore: a harness that cannot list its models is offered with its default one
    const models = await h.models().catch(() => []);
    if (models.length === 0)
      out.push({ harness: h.id, model: null, harnessName: h.name, modelName: null, tier: null });
    for (const m of models)
      out.push({
        harness: h.id,
        model: m.id,
        harnessName: h.name,
        modelName: m.name,
        tier: m.tier,
      });
  }
  return out;
}

/**
 * The most models of one harness the router is shown. A harness may list hundreds (Cursor lists
 * the account's whole catalog) and `@polvo/router` refuses more than 50 candidates in all, so the
 * router sees each harness's first models: a harness lists its recommended ones first. Manual
 * picks and agent defaults still check the full list.
 */
export const ROUTER_MODELS_PER_HARNESS = 12;

export function routerCandidates(
  all: RouterCandidate[],
  perHarness: number = ROUTER_MODELS_PER_HARNESS,
): RouterCandidate[] {
  const count = new Map<string, number>();
  return all.filter((c) => {
    const n = count.get(c.harness) ?? 0;
    count.set(c.harness, n + 1);
    return n < perHarness;
  });
}

export async function pickHarness(p: {
  space: SpaceRef;
  registry: Registry;
  router: RouterHook | null | undefined;
  redactor: SecretRedactor;
  log: Logger;
  agent: Agent;
  prompt: string;
  hasAttachments: boolean;
  manual: { harness: string; model: string | null } | null;
  /** False: use the agent's default (a delegated child whose agent has a harness set). */
  route: boolean;
}): Promise<Pick> {
  const harnesses = p.registry.harnesses().map((r) => r.value);
  if (harnesses.length === 0)
    throw new EngineError(
      "harness_unavailable",
      "No harness is enabled in this space. Enable one under Plugins.",
    );
  const candidates = await candidatesOf(harnesses);
  const has = (harness: string, model: string | null) =>
    candidates.some((c) => c.harness === harness && (model === null || c.model === model));

  if (p.manual) {
    if (!harnesses.some((h) => h.id === p.manual!.harness))
      throw new EngineError(
        "harness_unavailable",
        `The harness "${p.manual.harness}" is not enabled in this space.`,
      );
    if (p.manual.model !== null && !has(p.manual.harness, p.manual.model))
      throw new EngineError(
        "harness_unavailable",
        `The harness "${p.manual.harness}" does not offer the model "${p.manual.model}".`,
      );
    return {
      harness: p.manual.harness,
      model: p.manual.model,
      source: "owner",
      reason: "Picked by hand.",
      costMicrousd: 0,
      skipped: null,
    };
  }

  // The agent's default; when it names nothing usable, the first thing the space offers.
  const own = p.agent.harness && harnesses.some((h) => h.id === p.agent.harness);
  const first = candidates[0]!;
  const fallback: RouterCandidate = own
    ? (candidates.find(
        (c) => c.harness === p.agent.harness && (p.agent.model ? c.model === p.agent.model : true),
      ) ?? candidates.find((c) => c.harness === p.agent.harness)!)
    : first;
  // An agent default without a model means the harness's own default (model null).
  const fallbackModel = own
    ? p.agent.model && has(p.agent.harness!, p.agent.model)
      ? p.agent.model
      : null
    : fallback.model;
  const byDefault = (skipped: Pick["skipped"]): Pick => ({
    harness: fallback.harness,
    model: fallbackModel,
    source: own ? "agent_default" : "fallback",
    reason: own ? "The agent's default." : "The first harness enabled in this space.",
    costMicrousd: 0,
    skipped,
  });
  if (!p.router || !p.route || candidates.length === 1) return byDefault(null);

  try {
    const answer = await p.router.pick(p.space, {
      prompt: p.redactor.redact(p.prompt),
      agent: { name: p.agent.name, description: p.agent.description },
      candidates: routerCandidates(candidates),
      fallback,
      hasAttachments: p.hasAttachments,
    });
    const cost = Math.max(0, Math.round(answer.costMicrousd));
    if (answer.skipped) return { ...byDefault(answer.skipped), costMicrousd: cost };
    if (!has(answer.harness, answer.model))
      return {
        ...byDefault({
          code: "invalid_pick",
          detail: "The router picked something this space does not offer.",
        }),
        costMicrousd: cost,
      };
    return {
      harness: answer.harness,
      model: answer.model,
      source: answer.source,
      reason: clip(p.redactor.redact(answer.reason), 300),
      costMicrousd: cost,
      skipped: null,
    };
  } catch (err) {
    p.log.warn({ err }, "router failed");
    return byDefault({ code: "router_error", detail: "The router did not answer." });
  }
}
