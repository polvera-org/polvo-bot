/**
 * `@polvo/db/github`: the GitHub plugin's tables (`gh_*`) and their base repositories, for
 * `packages/plugins/github`. The tables are migrated with every space's schema (tenant 0005).
 */
export * from "./github-types.js";

import * as github from "./repos/github.js";
import { spaceFns } from "./scope.js";

export const {
  getGhIdentity,
  saveGhIdentity,
  clearGhIdentity,
  getGhRepo,
  listGhRepos,
  upsertGhRepo,
  getGhPr,
  listOpenGhPrs,
  listOpenGhPrsAll,
  seeGhPr,
  closeGhPrsExcept,
  setGhPrHeadOwn,
  setGhPrReady,
  takeGhSync,
  setGhPrCi,
  listGhPrsCiDue,
  ghRepoHasCi,
  setGhPrRerun,
  getGhRun,
  findGhRunOfNode,
  findGhRunForHead,
  insertGhRun,
  updateGhRun,
  setGhRunApproval,
  dismissGhRun,
  listGhRuns,
  countGhRunsByState,
  isGhFixPr,
  getGhChecks,
  latestGhChecksOfHead,
  saveGhChecks,
  insertGhQuestions,
  listGhQuestions,
  getGhQuestions,
  updateGhQuestion,
  markGhQuestionsFired,
  syncGhPrOpenQuestions,
  listGhDaily,
  getGhDaily,
  takeGhQuota,
} = spaceFns(github);
export type {
  GhPrSeen,
  GhPrCiPatch,
  GhChecks,
  GhDaily,
  GhIdentity,
  GhNewQuestion,
  GhNewRun,
  GhPr,
  GhQuestion,
  GhRepo,
  GhRun,
} from "./repos/github.js";
