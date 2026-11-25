// `@polvo/router` behind the engine's `RouterHook`.
import type { RouterCandidate, RouterHook } from "@polvo/engine";
import type { Candidate, createRouter } from "@polvo/router";

const DEFAULT_MODEL = "default";

/** `@polvo/router` behind the engine's `RouterHook`. Without a key it answers at once, with no call. */
export function routerHook(router: ReturnType<typeof createRouter>): RouterHook {
  const toCandidate = (c: RouterCandidate): Candidate => ({
    harness: c.harness,
    model: c.model ?? DEFAULT_MODEL,
    name: [c.harnessName, c.modelName].filter(Boolean).join(" "),
    tier: c.tier ?? "balanced",
  });
  return {
    async pick(_space, req) {
      const decision = await router.route(
        {
          prompt: req.prompt,
          agent: req.agent,
          candidates: req.candidates.map(toCandidate),
          hasWorkspace: false,
          hasAttachments: req.hasAttachments,
        },
        toCandidate(req.fallback),
      );
      const chosen =
        req.candidates.find(
          (c) => c.harness === decision.candidate.harness && (c.model ?? DEFAULT_MODEL) === decision.candidate.model,
        ) ?? req.fallback;
      return {
        harness: chosen.harness,
        model: chosen.model,
        source: decision.source,
        reason: decision.reason,
        costMicrousd: decision.costMicrousd,
        ...(decision.skipped ? { skipped: decision.skipped } : {}),
      };
    },
  };
}
