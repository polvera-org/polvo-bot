import type { BudgetRow, CredentialRow, WorkspaceRow } from "../types";
import { fid } from "../ids";
import { ago, AGENT, K, SPACE, WORKSPACE } from "./ids";

export const workspaces = (): WorkspaceRow[] => [
  {
    id: WORKSPACE.caciSite,
    spaceId: SPACE.caci,
    name: "shop-site",
    source: { kind: "clone", url: "https://git.example.com/caci/shop-site.git" },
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
    createdAt: ago(12),
    updatedAt: ago(3),
  },
  {
    id: WORKSPACE.museApp,
    spaceId: SPACE.muse,
    name: "muse-app",
    source: { kind: "path", path: "~/work/muse-app" },
    defaultBranch: "main",
    status: "ready",
    createdAt: ago(20),
    updatedAt: ago(1),
  },
  {
    id: WORKSPACE.museDocs,
    spaceId: SPACE.muse,
    name: "muse-docs",
    source: { kind: "clone", url: "https://git.example.com/muse/docs.git" },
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
    spaceId: SPACE.caci,
    name: "Slack (shop team)",
    type: "bearer",
    allowedHosts: ["slack.com"],
    pluginId: "slack",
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
    lastUsedAt: ago(0, 6),
    createdAt: ago(14),
    updatedAt: ago(14),
  },
  {
    id: fid(K.credential, 301),
    spaceId: SPACE.muse,
    name: "Package registry",
    type: "bearer",
    allowedHosts: ["registry.example.com"],
    pluginId: null,
    lastUsedAt: null,
    createdAt: ago(10),
    updatedAt: ago(10),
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
  [AGENT.caciShop]: 4.75,
  [AGENT.caciCopy]: 2.3,
  [AGENT.museBuilder]: 21.6,
  [AGENT.museReviewer]: 5.9,
};

/** Time zone each space's schedules read in. */
export const spaceTimezones: Record<string, string> = {
  [SPACE.polvera]: "America/Sao_Paulo",
  [SPACE.caci]: "America/Sao_Paulo",
  [SPACE.muse]: "Europe/Lisbon",
};

/** Spending limits per space. Muse has none set, so its budget screen starts empty. */
export const budgets = (): BudgetRow[] => [
  { id: SPACE.polvera, spaceId: SPACE.polvera, monthlyLimitUsd: 60, perRunLimitUsd: 4 },
  { id: SPACE.caci, spaceId: SPACE.caci, monthlyLimitUsd: 25, perRunLimitUsd: null },
];
