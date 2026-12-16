// --- bundled automations -------------------------------------------------------------------------
// The GitHub plugin bundles no automation since #623. The reviewer key is what the review tool
// asks the core catalog for.

export const GITHUB_BUNDLE_KEYS = {
  /** The roster's reviewer, Vero, from the core catalog: PR reviews use its rubric, model and caps. */
  reviewer: "core/wren",
  /** The roster's builder, Ayan: fixes and base syncs, under its own model and caps. */
  fixer: "core/bram",
} as const;

/** Where the reviewer and fixer come from: the core catalog's plugin id, for `BundledAgents.ensure`. */
export const GITHUB_AGENT_SOURCE = "bundles";
