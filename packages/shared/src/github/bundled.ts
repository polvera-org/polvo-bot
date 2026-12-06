import { z } from "zod";

import { githubFullName } from "./names.js";
import { GITHUB_MAX_CAPS, githubCheckCommand, githubHarness, githubOnlyLabel } from "./params.js";
import { answerersField } from "./answerers.js";
import { githubChecksMode, githubLandFixes } from "./nodes.js";

// --- bundled automations -------------------------------------------------------------------------

export const GITHUB_BUNDLE_KEYS = {
  /** The roster's reviewer, Vero, from the core catalog: PR reviews use its rubric, model and caps. */
  reviewer: "core/wren",
  /** The roster's builder, Ayan: fixes and base syncs, under its own model and caps. */
  fixer: "core/bram",
  reviewPrs: "github/review-prs",
  reviewFixPrs: "github/review-fix-prs",
  reviewResolvePrs: "github/review-resolve-prs",
} as const;

/** Where the reviewer and fixer come from: the core catalog's plugin id, for `BundledAgents.ensure`. */
export const GITHUB_AGENT_SOURCE = "bundles";

/**
 * What the switches turn on for a repo. `none`: no managed automation is enabled. `review_fix`
 * is "Fix small things", `review_resolve` is "Review and fix issues".
 */
export const GITHUB_PRESETS = ["none", "review", "review_fix", "review_resolve"] as const;
export const githubPreset = z.enum(GITHUB_PRESETS);
export type GithubPreset = z.infer<typeof githubPreset>;

/**
 * The parameters of a managed automation, written into its graph at install (`{ "$param": … }`
 * slots, see the contract). The same names on every bundled automation. `answerers`,
 * `landFixes`, `checksMode` and `onlyLabel` have defaults so parameters stored before they
 * existed still parse.
 */
export const githubAutomationParams = z.strictObject({
  repo: githubFullName,
  harness: githubHarness,
  reviewsPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.reviewsPerDay),
  fixesPerDay: z.number().int().min(0).max(GITHUB_MAX_CAPS.fixesPerDay),
  checks: z.array(githubCheckCommand).max(5),
  answerers: answerersField.default([]),
  landFixes: githubLandFixes.default("never"),
  checksMode: githubChecksMode.default("ci"),
  onlyLabel: githubOnlyLabel.default(""),
});
export type GithubAutomationParams = z.infer<typeof githubAutomationParams>;

const DEFAULTED = ["answerers", "landFixes", "checksMode", "onlyLabel"] as const;

/**
 * The defaults of the parameters added after the first managed copies were installed: filled in
 * under a copy's stored parameters whenever its graph is rendered (update, its preview, reset), so
 * a copy stored before a parameter existed still renders.
 */
export const githubAutomationParamDefaults = Object.fromEntries(
  DEFAULTED.map((k) => [k, githubAutomationParams.shape[k].parse(undefined)]),
) as Pick<GithubAutomationParams, (typeof DEFAULTED)[number]>;
