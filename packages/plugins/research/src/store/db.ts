// Database access for the stages. Every read and write is a named operation of `@polvo/db` on the
// space (`rs_*` tables): the base repositories of `@polvo/db/research` and the research usecases.
// Each one takes its own connection, or one transaction when it writes several rows together, and
// none is held across a network call. Tests swap single operations through `Store`.
import {
  attachStoryItems,
  clusterResearchItem,
  failingResearchSources,
  getResearchRunOfJob,
  isStoredResearchUrl,
  openResearchRunByKey,
  pendingEnrichment,
  recentWebTitles,
  recordResearchSourceResults,
  releaseDossierDay,
  saveCorroboration,
  saveEnrichments,
  saveResearchStage,
  scoreResearchRun,
  stageCountSince,
  storeResearchItem,
  storyCandidates,
  storyRankRows,
  storyReadUrls,
  storySourceItemUrls,
  topResearchStories,
  unclusteredItems,
  upsertResearchSources,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { claimDossierDay, getItemText, putDossier, putItemText } from "@polvo/db/research";

/** The default: the space's own database. */
export const spaceStore = {
  openResearchRunByKey,
  getResearchRunOfJob,
  saveResearchStage,
  stageCountSince,
  failingResearchSources,
  upsertResearchSources,
  recordResearchSourceResults,
  storeResearchItem,
  pendingEnrichment,
  saveEnrichments,
  unclusteredItems,
  clusterResearchItem,
  storyCandidates,
  attachStoryItems,
  scoreResearchRun,
  storyRankRows,
  recentWebTitles,
  storySourceItemUrls,
  saveCorroboration,
  storyReadUrls,
  releaseDossierDay,
  // The repositories also take a handle until the shim goes; the store passes a space only.
  claimDossierDay: (space: SpaceRef, day: string) => claimDossierDay(space, day),
  getItemText: (space: SpaceRef, url: string) => getItemText(space, url),
  putItemText: (space: SpaceRef, t: Parameters<typeof putItemText>[1]) => putItemText(space, t),
  putDossier: (space: SpaceRef, d: Parameters<typeof putDossier>[1]) => putDossier(space, d),
  topResearchStories,
  isStoredResearchUrl,
};

export type Store = typeof spaceStore;
