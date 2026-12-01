import type { PageRow } from "../types";
import { fid } from "../ids";
import { ago, AGENT, K, SPACE, threadOf, WORKSPACE } from "./ids";

/**
 * Pages, in the polvera space unless said otherwise. Together they put every state of the
 * Pages and Page screens one tap away:
 *
 * | Page                   | State                                                              |
 * | ---------------------- | ------------------------------------------------------------------ |
 * | `zine-001`             | live, with a newer version waiting; versions with warnings         |
 * | `reading-list`         | live and current; an older version to go back to                   |
 * | `lesson-attention`     | never published; the agent's last build was refused (problems)     |
 * | `newsletter-welcome`   | never published; a publish waits for the owner's OK                |
 * | `about-polvera`        | never published; the owner said no to publishing version 2         |
 * | `spring-sale`          | taken down: published once, offline now                            |
 * | `changelog` (Mavu)     | never published, one version                                       |
 *
 * COBU has no pages, which is the empty state. After a change here, "Reset demo data".
 */
type Version = {
  n: number;
  at: [number, number];
  by: "lesson-writer" | "zine-editor" | "release-manager";
  summary: string;
  size: number;
  files: number;
  warnings?: string[];
  published?: [number, number];
};

const MAKER_THREAD: Record<Version["by"], string | null> = {
  "lesson-writer": threadOf(AGENT.polLesson),
  "zine-editor": threadOf(AGENT.polZine),
  "release-manager": null,
};

function row(
  spec: {
    n: number;
    space: string;
    workspace: string | null;
    name: string;
    title: string;
    created: [number, number];
    status: PageRow["status"];
    live: number | null;
    published: [number, number] | null;
    rejected?: PageRow["rejected"];
  },
  versions: Version[],
): PageRow {
  const newest = versions.reduce((a, v) => (v.n > a.n ? v : a));
  return {
    id: fid(K.page, spec.n),
    spaceId: spec.space,
    name: spec.name,
    title: spec.title,
    status: spec.status,
    target: { kind: "local", url: "", private: true },
    liveUrl: null,
    liveVersion: spec.live,
    publishedAt: spec.published ? ago(...spec.published) : null,
    workspaceId: spec.workspace,
    createdAt: ago(...spec.created),
    updatedAt: ago(...newest.at),
    ...(spec.rejected ? { rejected: spec.rejected } : {}),
    deploys: [...versions]
      .sort((a, b) => b.n - a.n)
      .map((v) => ({
        id: fid(K.deploy, spec.n * 10 + v.n),
        version: v.n,
        status: "ready" as const,
        errorCode: null,
        fileCount: v.files,
        sizeBytes: v.size,
        live: spec.live === v.n,
        previewUrl: null,
        changeSummary: v.summary,
        sessionId: null,
        createdByKind: "agent" as const,
        createdById: v.by,
        createdAt: ago(...v.at),
        finishedAt: ago(...v.at),
        threadId: MAKER_THREAD[v.by],
        warnings: v.warnings ?? [],
        publishedAt: v.published ? ago(...v.published) : null,
        previewExpiresAt: null,
      })),
  };
}

export const pages = (): PageRow[] => [
  row(
    {
      n: 201,
      space: SPACE.polvera,
      workspace: WORKSPACE.polBook,
      name: "zine-001",
      title: "How a model reads a prompt",
      created: [5, 0],
      status: "live",
      live: 2,
      published: [1, 2],
    },
    [
      {
        n: 3,
        at: [0, 5],
        by: "lesson-writer",
        summary: "Tighter intro, new diagram caption",
        size: 412_300,
        files: 14,
        warnings: ["index.html: 1 image(s) without alt text (first on line 58)."],
      },
      {
        n: 2,
        at: [1, 3],
        by: "zine-editor",
        summary: "Fixed typos after review",
        size: 409_800,
        files: 14,
        published: [1, 2],
      },
      {
        n: 1,
        at: [5, 0],
        by: "lesson-writer",
        summary: "First draft",
        size: 388_100,
        files: 12,
        warnings: [
          "index.html: 2 image(s) without alt text (first on line 41).",
          'index.html: no <meta name="viewport">; phones will zoom out.',
        ],
      },
    ],
  ),
  row(
    {
      n: 202,
      space: SPACE.polvera,
      workspace: WORKSPACE.polBook,
      name: "reading-list",
      title: "Reading list, week 12",
      created: [9, 0],
      status: "live",
      live: 2,
      published: [3, 4],
    },
    [
      {
        n: 2,
        at: [3, 5],
        by: "zine-editor",
        summary: "Added the two papers from Tuesday",
        size: 61_400,
        files: 5,
        published: [3, 4],
      },
      {
        n: 1,
        at: [9, 0],
        by: "zine-editor",
        summary: "First list",
        size: 52_900,
        files: 5,
        published: [8, 20],
      },
    ],
  ),
  row(
    {
      n: 203,
      space: SPACE.polvera,
      workspace: WORKSPACE.polBook,
      name: "lesson-attention",
      title: "Attention, in one picture",
      created: [2, 0],
      status: "draft",
      live: null,
      published: null,
      rejected: {
        at: ago(0, 3),
        madeBy: { agentId: AGENT.polLesson, threadId: threadOf(AGENT.polLesson) },
        issues: [
          {
            reason: "index_missing",
            message: "The site has no index.html at its root.",
          },
          {
            reason: "event_handler",
            message:
              'Inline event handlers are not allowed: onclick on <button> in "diagram.html" (line 12).',
            file: "diagram.html",
            line: 12,
          },
        ],
      },
    },
    [
      {
        n: 1,
        at: [2, 0],
        by: "lesson-writer",
        summary: "First version with the diagram",
        size: 188_700,
        files: 7,
      },
    ],
  ),
  row(
    {
      n: 204,
      space: SPACE.polvera,
      workspace: WORKSPACE.polBook,
      name: "newsletter-welcome",
      title: "Welcome to the newsletter",
      created: [0, 6],
      status: "draft",
      live: null,
      published: null,
    },
    [
      {
        n: 1,
        at: [0, 6],
        by: "zine-editor",
        summary: "Welcome page with the sign-up note",
        size: 44_200,
        files: 4,
      },
    ],
  ),
  row(
    {
      n: 205,
      space: SPACE.polvera,
      workspace: WORKSPACE.polBook,
      name: "about-polvera",
      title: "About polvera",
      created: [4, 0],
      status: "draft",
      live: null,
      published: null,
    },
    [
      {
        n: 2,
        at: [0, 8],
        by: "lesson-writer",
        summary: "Shorter, with the team photo",
        size: 233_000,
        files: 6,
        warnings: [
          "index.html: <html> has no lang attribute.",
          "index.html: the page has no <title>.",
        ],
      },
      { n: 1, at: [4, 0], by: "lesson-writer", summary: "First draft", size: 190_400, files: 6 },
    ],
  ),
  row(
    {
      n: 206,
      space: SPACE.polvera,
      workspace: WORKSPACE.polBook,
      name: "spring-sale",
      title: "Spring zine sale",
      created: [30, 0],
      status: "unpublished",
      live: null,
      published: [29, 0],
    },
    [
      {
        n: 1,
        at: [30, 0],
        by: "zine-editor",
        summary: "Sale page with the three bundles",
        size: 97_600,
        files: 8,
        published: [29, 0],
      },
    ],
  ),
  row(
    {
      n: 301,
      space: SPACE.mavu,
      workspace: WORKSPACE.mavuDocs,
      name: "changelog",
      title: "Mavu changelog",
      created: [2, 0],
      status: "draft",
      live: null,
      published: null,
    },
    [
      {
        n: 1,
        at: [2, 0],
        by: "release-manager",
        summary: "Initial changelog page",
        size: 21_400,
        files: 3,
      },
    ],
  ),
];

/** Publishes already asked about, created the first time the pages are read. */
export const PUBLISH_SEEDS: {
  name: string;
  version: number;
  status: "pending" | "denied";
  /** Hours ago it was asked; for a denied one it was answered a little later. */
  askedHoursAgo: number;
}[] = [
  { name: "newsletter-welcome", version: 1, status: "pending", askedHoursAgo: 1 },
  { name: "about-polvera", version: 2, status: "denied", askedHoursAgo: 4 },
];

/** Wording the mock's preview pages use, per page. Anything else gets a generic paragraph. */
const BLURBS: Record<string, string> = {
  "zine-001":
    "A model never sees your words. It sees small pieces of them. This page walks one sentence through that, piece by piece, and shows where the everyday picture stops being true.",
  "reading-list":
    "Five things worth your evening this week: two papers, one talk, one essay and a very good thread. Each comes with one line on why.",
  "lesson-attention":
    "Attention in one picture: every word looks at every other word and decides how much to care.",
  "newsletter-welcome":
    "Thanks for signing up. Once a week you get one idea, drawn, with the honest part where it stops being true.",
  "about-polvera":
    "polvera teaches adults how AI works and how to practise agentic engineering, visually and without the noise.",
  "spring-sale": "Three zine bundles, one weekend, until the pile runs out.",
  changelog: "What changed in Mavu, newest first.",
};

/**
 * A small, self-contained page for the preview frame. It uses system colours, so it follows light
 * and dark without a raw colour in the source, and it carries the version so a different version
 * is visibly different.
 */
export function previewDocument(page: { name: string; title: string }, version: number): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const blurb = BLURBS[page.name] ?? "A small page an agent built for you.";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 18px/1.55 Georgia, "Times New Roman", serif; background: Canvas; color: CanvasText; }
  main { max-width: 34rem; margin: 0 auto; padding: 3rem 1.25rem 4rem; }
  small { font: 600 12px/1 system-ui, sans-serif; letter-spacing: .08em; text-transform: uppercase; color: GrayText; }
  h1 { font: 900 2.4rem/1.05 system-ui, sans-serif; margin: .8rem 0 1rem; }
  p { margin: 0 0 1.2rem; }
  a.button { display: inline-block; padding: .7rem 1.2rem; border-radius: 999px; background: AccentColor; color: AccentColorText; font: 600 1rem system-ui, sans-serif; text-decoration: none; }
  footer { margin-top: 3rem; color: GrayText; font: 14px system-ui, sans-serif; }
</style>
</head>
<body>
<main>
  <small>polvera</small>
  <h1>${esc(page.title)}</h1>
  <p>${esc(blurb)}</p>
  <p><a class="button" href="#more">Read on</a></p>
  <footer id="more">Version ${version} of ${esc(page.name)}</footer>
</main>
</body>
</html>`;
}
