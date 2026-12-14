// @polvo/shared: DTOs and wire types shared by apps/web and apps/api. Browser-safe only.
//
// One file per domain, so steps that run in parallel each touch only their own.
//
// Ported from ref-a: errors, spaces, agents, skills, credentials, run events, pages (from sites).
// New and PROVISIONAL until the `contract-freeze` step: auth, workspaces, sessions, threads,
// plugins, market, team, automations, settings, and the additions marked in each ported file.

export * from "./common.js";
export * from "./errors.js";
export * from "./spaces.js";
export * from "./auth.js";
export * from "./agents.js";
export * from "./agentStyle.js";
export * from "./agentProfile.js";
export * from "./scorecard.js";
export * from "./skills.js";
export * from "./credentials.js";
export * from "./workspaces.js";
export * from "./run-events.js";
export * from "./sessions.js";
export * from "./threads.js";
export * from "./plugins.js";
export * from "./market.js";
export * from "./team.js";
export * from "./automations.js";
export * from "./pages.js";
export * from "./settings.js";
export * from "./github.js";
export * from "./nav-prefs.js";
export * from "./folder-files.js";
export * from "./folder-disk.js";
export * from "./space-files.js";
export * from "./push.js";
export * from "./orchestration.js";
export * from "./review.js";
export * from "./proposals.js";
export * from "./work.js";
export * from "./office.js";
export * from "./memory.js";
export * from "./calls.js";
export * from "./updates.js";
export * from "./change-proposals.js";

export * from "./evals.js";
export { PR_QUALITY_RUBRIC, PR_QUALITY_RUBRIC_V1 } from "./rubrics/pr-quality.js";
