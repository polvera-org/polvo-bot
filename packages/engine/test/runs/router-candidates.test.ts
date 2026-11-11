// What the router is shown when a harness lists hundreds of models (Cursor's live catalog):
// `@polvo/router` refuses more than 50 candidates, which would skip routing for every chat.
import { describe, expect, it } from "vitest";

import type { RouterCandidate } from "../../src/routing/index.js";
import { ROUTER_MODELS_PER_HARNESS, routerCandidates } from "../../src/runs/routing.js";

const c = (harness: string, model: string): RouterCandidate => ({
  harness,
  model,
  harnessName: harness,
  modelName: model,
  tier: "balanced",
});

describe("routerCandidates", () => {
  it("keeps each harness's first models, in order, and stays under the router's 50", () => {
    const cursor = Array.from({ length: 276 }, (_, i) => c("cursor", `m${i}`));
    const claude = [c("claude", "opus"), c("claude", "sonnet")];
    const out = routerCandidates([...claude, ...cursor]);
    expect(out.slice(0, 2)).toEqual(claude);
    expect(out.slice(2).map((x) => x.model)).toEqual(
      cursor.slice(0, ROUTER_MODELS_PER_HARNESS).map((x) => x.model),
    );
    expect(out.length).toBeLessThanOrEqual(50);
  });

  it("a short list is unchanged", () => {
    const all = [c("claude", "a"), c("cursor", "b"), c("claude", "c")];
    expect(routerCandidates(all)).toEqual(all);
  });
});
