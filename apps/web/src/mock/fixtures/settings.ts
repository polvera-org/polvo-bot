import type { BudgetRow, CredentialRow, WorkspaceRow } from "../types";
import { fid } from "../ids";
import { ago, AGENT, K, SPACE, WORKSPACE } from "./ids";

export const workspaces = (): WorkspaceRow[] => [
  {
    id: WORKSPACE.cobuSite,
    spaceId: SPACE.cobu,
    name: "shop-site",
    source: { kind: "clone", url: "https://git.example.com/cobu/shop-site.git" },
    defaultBranch: "main",
    status: "ready",
    createdAt: ago(40),
    updatedAt: ago(2),
  },
  {
    id: WORKSPACE.polBook,
    spaceId: SPACE.polvera,
    name: "book",
    source: { kind: "path", path: "~/work/polvera-book" },
    defaultBranch: "main",
    status: "ready",
    checkCommand: "pnpm turbo run typecheck test",
    createdAt: ago(30),
    updatedAt: ago(1),
  },
  {
    id: fid(K.workspace, 202),
    spaceId: SPACE.polvera,
    name: "zine-notes",
    source: { kind: "path", path: "~/work/zine-notes" },
    defaultBranch: "main",
    status: "missing",
    problem: {
      message: "There is no folder at ~/work/zine-notes.",
      fix: "Check the folder is still there, or remove this workspace.",
    },
    createdAt: ago(12),
    updatedAt: ago(3),
  },
  {
    id: WORKSPACE.mavuApp,
    spaceId: SPACE.mavu,
    name: "mavu-app",
    source: { kind: "path", path: "~/work/mavu-app" },
    defaultBranch: "main",
    status: "ready",
    createdAt: ago(20),
    updatedAt: ago(1),
  },
  {
    id: WORKSPACE.mavuDocs,
    spaceId: SPACE.mavu,
    name: "mavu-docs",
    source: { kind: "clone", url: "https://git.example.com/mavu/docs.git" },
    defaultBranch: "main",
    status: "cloning",
    createdAt: ago(0, 1),
    updatedAt: ago(0, 1),
  },
];

/**
 * Credential metadata only. No secret values, real or fake, exist anywhere in the mock: the
 * create handler drops `secret` on arrival.
 */
export const credentials = (): CredentialRow[] => [
  {
    id: fid(K.credential, 101),
    spaceId: SPACE.cobu,
    name: "Slack (shop team)",
    type: "bearer",
    allowedHosts: ["slack.com"],
    pluginId: "slack",
    proxy: null,
    lastUsedAt: ago(0, 3),
    createdAt: ago(30),
    updatedAt: ago(30),
  },
  {
    id: fid(K.credential, 201),
    spaceId: SPACE.polvera,
    name: "News search API",
    type: "api_key",
    allowedHosts: ["api.search.example.com"],
    pluginId: "research",
    proxy: null,
    lastUsedAt: ago(0, 6),
    createdAt: ago(14),
    updatedAt: ago(14),
  },
  {
    id: fid(K.credential, 301),
    spaceId: SPACE.mavu,
    name: "Package registry",
    type: "bearer",
    allowedHosts: ["registry.example.com"],
    pluginId: null,
    proxy: null,
    lastUsedAt: null,
    createdAt: ago(10),
    updatedAt: ago(10),
  },
  // The two inference keys agents' own code can use through polvo's proxy (#330): one with a
  // lower request cap than the default, one on the defaults. Polvera has none, so its screen
  // still shows the ready-made OpenRouter row.
  {
    id: fid(K.credential, 302),
    spaceId: SPACE.mavu,
    name: "OpenRouter",
    type: "api_key",
    allowedHosts: ["openrouter.ai"],
    pluginId: null,
    proxy: { maxRequestsPerRun: 100 },
    lastUsedAt: ago(1),
    createdAt: ago(9),
    updatedAt: ago(9),
  },
  {
    id: fid(K.credential, 303),
    spaceId: SPACE.mavu,
    name: "OpenAI",
    type: "api_key",
    allowedHosts: ["api.openai.com"],
    pluginId: null,
    proxy: null,
    lastUsedAt: null,
    createdAt: ago(8),
    updatedAt: ago(8),
  },
];

/**
 * What each agent has already spent this month, before any run played in this browser. Runs that
 * happen in the mock add to it. Amounts are what a small company's month plausibly looks like.
 */
export const monthlySpendUsd: Record<string, number> = {
  [AGENT.polLesson]: 11.4,
  [AGENT.polResearch]: 17.85,
  [AGENT.polReview]: 3.2,
  [AGENT.polZine]: 6.1,
  [AGENT.cobuShop]: 4.75,
  [AGENT.cobuCopy]: 2.3,
  [AGENT.mavuBuilder]: 21.6,
  [AGENT.mavuReviewer]: 5.9,
};

/** Time zone each space's schedules read in. */
export const spaceTimezones: Record<string, string> = {
  [SPACE.polvera]: "America/Sao_Paulo",
  [SPACE.cobu]: "America/Sao_Paulo",
  [SPACE.mavu]: "Europe/Lisbon",
};

/** Spending limits per space. Mavu has none set, so its budget screen starts empty. */
export const budgets = (): BudgetRow[] => [
  { id: SPACE.polvera, spaceId: SPACE.polvera, monthlyLimitUsd: 60, perRunLimitUsd: 4 },
  { id: SPACE.cobu, spaceId: SPACE.cobu, monthlyLimitUsd: 25, perRunLimitUsd: null },
];
