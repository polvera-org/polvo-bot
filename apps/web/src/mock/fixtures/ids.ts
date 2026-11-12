import { fid } from "../ids";

/** Fixture ids are stable (`fid(kind, n)`), so cross-links survive a reseed. */
export const K = {
  space: 1,
  agent: 2,
  skill: 3,
  workspace: 4,
  credential: 5,
  edge: 6,
  automation: 7,
  automationRun: 8,
  page: 9,
  deploy: 10,
  session: 11,
  message: 12,
  run: 13,
  misc: 14,
  thread: 15,
  child: 16,
  review: 17,
  note: 18,
} as const;

export const SPACE = { caci: fid(K.space, 1), polvera: fid(K.space, 2), muse: fid(K.space, 3) };

export const AGENT = {
  caciShop: fid(K.agent, 101),
  caciCopy: fid(K.agent, 102),
  caciStock: fid(K.agent, 103),
  polLesson: fid(K.agent, 201),
  polResearch: fid(K.agent, 202),
  polReview: fid(K.agent, 203),
  polZine: fid(K.agent, 204),
  museBuilder: fid(K.agent, 301),
  museReviewer: fid(K.agent, 302),
  museRelease: fid(K.agent, 303),
};

export const SKILL = {
  caciListing: fid(K.skill, 101),
  caciVoice: fid(K.skill, 102),
  polOutline: fid(K.skill, 201),
  polFactCheck: fid(K.skill, 202),
  polDigest: fid(K.skill, 203),
  museReview: fid(K.skill, 301),
  museNotes: fid(K.skill, 302),
};

export const WORKSPACE = {
  caciSite: fid(K.workspace, 101),
  polBook: fid(K.workspace, 201),
  museApp: fid(K.workspace, 301),
  museDocs: fid(K.workspace, 302),
};

/** Thread of a fixture agent: same row number as the agent, so the two ids read alike. */
export const threadOf = (agentId: string) => fid(K.thread, Number(agentId.slice(-12)));
/** Thread of a fixture routine. */
export const routineThread = (automationId: string) =>
  fid(K.thread, 9000 + Number(automationId.slice(-12)));

export const AUTOMATION = { slackAsk: fid(K.automation, 101), digest: fid(K.automation, 201) };

/** The single owner every fixture is created by. Generic, not a real person. */
export const OWNER = { id: "owner", name: "Sam Rivera", email: "sam@example.com" };

/** ISO timestamp `days` (+ `hours`) before now. Computed at seed time, so demos look recent. */
export function ago(days: number, hours = 0, minutes = 0): string {
  return new Date(Date.now() - ((days * 24 + hours) * 60 + minutes) * 60_000).toISOString();
}
