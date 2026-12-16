import {
  FOLDER_IMAGE_MAX_BYTES,
  FOLDER_LIST_MAX,
  FOLDER_TEXT_MAX_BYTES,
  type FolderEntryDto,
  type FolderFileContent,
} from "@polvo/shared";

import { fid } from "../ids";
import { K, WORKSPACE } from "./ids";
import { PREVIEW_HTML, PREVIEW_PDF, isPdfBytes } from "./previews";

/*
 * The demo's folder trees (`docs/plans/folders-tab.plan.mdx`): in memory, one per workspace id,
 * read only. No file holds a secret-looking value; `.env` is listed and never read.
 */

export type FolderNode =
  | { kind: "file"; bytes: number; text?: string; data?: Uint8Array; sensitive?: boolean }
  | { kind: "link" }
  | { kind: "submodule" };

const enc = new TextEncoder();
const text = (body: string): FolderNode => ({ kind: "file", bytes: enc.encode(body).length, text: body });
const data = (bytes: Uint8Array): FolderNode => ({ kind: "file", bytes: bytes.length, data: bytes });

/** A real 1x1 PNG. */
const PNG_BYTES = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);
/** The head of a woff2 file, then NULs: binary by any test. */
const WOFF2_BYTES = Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0x1a, 0x2b]);

const README = `# Polvera book

A short book about **making small tools**. Written in plain markdown, built with a tiny script.

## Chapters

| Chapter | Pages | Status |
| --- | --- | --- |
| Start small | 12 | done |
| Ship it | 18 | draft |
| Keep it tidy | 9 | outline |

## Build it

\`\`\`ts
import { build } from "./src/index";

await build({ out: "dist", minify: true });
\`\`\`

## To do

- [x] Write the first chapter
- [x] Pick the cover
- [ ] Proofread "Ship it"
- [ ] Add an index

More in [the guide](docs/guide.md).
`;

const INDEX_TS = `export interface BuildOptions {
  out: string;
  minify?: boolean;
}

/** Turns the chapters into one page. */
export async function build(options: BuildOptions): Promise<string[]> {
  const chapters = ["start-small", "ship-it", "keep-it-tidy"];
  return chapters.map((name) => \`\${options.out}/\${name}.html\`);
}
`;

const STYLES_CSS = `:root {
  --page: #fbfaf7;
  --ink: #1d1b16;
}

body {
  margin: 0 auto;
  max-width: 38rem;
  background: var(--page);
  color: var(--ink);
  font: 1.0625rem/1.6 "Body", system-ui, sans-serif;
}
`;

const PACKAGE_JSON = `{
  "name": "polvera-book",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "build": "node scripts/build.mjs",
    "test": "vitest run"
  }
}
`;

const GUIDE_MD = `# Guide

How the book is put together.

1. Chapters live in \`src/\`.
2. Pictures live in \`assets/\`.
3. Run \`pnpm build\` to make the pages.
`;

const CI_YML = `name: ci
on:
  push:
    branches: [main]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pnpm install
      - run: pnpm test
`;

function bookFiles(): Record<string, FolderNode> {
  const files: Record<string, FolderNode> = {
    "README.md": text(README),
    "src/index.ts": text(INDEX_TS),
    "src/styles.css": text(STYLES_CSS),
    "package.json": text(PACKAGE_JSON),
    "docs/guide.md": text(GUIDE_MD),
    "assets/cover.png": data(PNG_BYTES),
    "fonts/body.woff2": data(WOFF2_BYTES),
    // 3 MB, no body kept: only its size.
    "data/big.csv": { kind: "file", bytes: 3_000_000 },
    ".env": { kind: "file", bytes: 24, sensitive: true },
    ".github/workflows/ci.yml": text(CI_YML),
    "empty.txt": { kind: "file", bytes: 0, text: "" },
    latest: { kind: "link" },
    "vendor/engine": { kind: "submodule" },
    "packages/app/src/features/editor/plugins/index.ts": text("export const plugins: string[] = [];\n"),
  };
  for (let i = 1; i <= 600; i++) {
    const n = String(i).padStart(3, "0");
    files[`assets/icons/icon-${n}.svg`] = text(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h${i % 8}v8H0z"/></svg>\n`);
  }
  return files;
}

function smallFiles(name: string, source: string, body: string): Record<string, FolderNode> {
  return {
    "README.md": text(`# ${name}\n\nA small project.\n\n- [ ] Write the docs\n`),
    [source]: text(body),
  };
}

const TREES: Record<string, () => Record<string, FolderNode>> = {
  [WORKSPACE.polBook]: bookFiles,
  [WORKSPACE.cobuSite]: () => ({
    ...smallFiles("shop-site", "src/main.ts", 'export const title = "Shop";\n'),
    "site/index.html": text(PREVIEW_HTML),
    "docs/handbook.pdf": data(PREVIEW_PDF),
  }),
  [WORKSPACE.mavuApp]: () =>
    smallFiles("mavu-app", "src/app.ts", 'export const name = "mavu";\n'),
};

/** What a workspace the fixtures do not know (one added in the demo) holds. */
const fallbackTree = () =>
  smallFiles("folder", "src/index.ts", "export {};\n");

/** The demo's pretend sha of a folder's base branch. */
export const folderSha = (workspaceId: string): string =>
  `${workspaceId}`.replace(/[^0-9a-f]/g, "").padEnd(40, "0").slice(0, 40);

interface Index {
  files: Map<string, FolderNode>;
  /** Every folder path, "" included. */
  dirs: Set<string>;
}

const indexes = new Map<string, Index>();

function indexOf(workspaceId: string): Index {
  const hit = indexes.get(workspaceId);
  if (hit) return hit;
  const files = new Map(Object.entries((TREES[workspaceId] ?? fallbackTree)()));
  const dirs = new Set([""]);
  for (const path of files.keys()) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  const made = { files, dirs };
  indexes.set(workspaceId, made);
  return made;
}

const isSensitive = (name: string, node: FolderNode) =>
  node.kind === "file" && (node.sensitive === true || name === ".env" || name.startsWith(".env."));

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type TreeAnswer =
  | { ok: true; entries: FolderEntryDto[]; total: number; truncated: boolean }
  | { ok: false; reason: "not_found" | "not_a_folder" };

/** One folder's entries: folders first, then the rest, each by name; at most FOLDER_LIST_MAX. */
export function folderTree(workspaceId: string, path: string): TreeAnswer {
  const { files, dirs } = indexOf(workspaceId);
  if (!dirs.has(path)) return { ok: false, reason: files.has(path) ? "not_a_folder" : "not_found" };
  const prefix = path === "" ? "" : `${path}/`;
  const all: FolderEntryDto[] = [];
  const seen = new Set<string>();
  for (const [full, node] of files) {
    if (!full.startsWith(prefix)) continue;
    const rest = full.slice(prefix.length);
    const slash = rest.indexOf("/");
    const name = slash === -1 ? rest : rest.slice(0, slash);
    if (seen.has(name)) continue;
    seen.add(name);
    all.push(
      slash === -1
        ? {
            name,
            path: full,
            kind: node.kind,
            bytes: node.kind === "file" ? node.bytes : null,
            sensitive: isSensitive(name, node),
          }
        : { name, path: `${prefix}${name}`, kind: "folder", bytes: null, sensitive: false },
    );
  }
  all.sort((a, b) => {
    const fa = a.kind === "folder" ? 0 : 1;
    const fb = b.kind === "folder" ? 0 : 1;
    return fa - fb || byCodePoint(a.name, b.name);
  });
  return {
    ok: true,
    entries: all.slice(0, FOLDER_LIST_MAX),
    total: all.length,
    truncated: all.length > FOLDER_LIST_MAX,
  };
}

const isPng = (b: Uint8Array) =>
  b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v);

export type FileAnswer =
  | { ok: true; bytes: number; content: FolderFileContent; raw: Uint8Array | null }
  | { ok: false; reason: "not_found" | "not_a_file" };

/** One file: how the API would show it. `raw` holds the picture or PDF bytes `/raw` may serve. */
export function folderFile(workspaceId: string, path: string): FileAnswer {
  const { files, dirs } = indexOf(workspaceId);
  const node = files.get(path);
  if (!node) return { ok: false, reason: dirs.has(path) ? "not_a_file" : "not_found" };
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (node.kind === "link") return { ok: true, bytes: 0, content: { kind: "link" }, raw: null };
  if (node.kind === "submodule") return { ok: true, bytes: 0, content: { kind: "submodule" }, raw: null };
  const ok = (content: FolderFileContent, raw: Uint8Array | null = null) =>
    ({ ok: true, bytes: node.bytes, content, raw }) as const;
  if (isSensitive(name, node)) return ok({ kind: "hidden" });
  if (node.data && isPng(node.data)) {
    return node.bytes <= FOLDER_IMAGE_MAX_BYTES
      ? ok({ kind: "image", mime: "image/png" }, node.data)
      : ok({ kind: "binary" });
  }
  if (node.data && isPdfBytes(node.data)) return ok({ kind: "pdf" }, node.data);
  if (node.bytes > FOLDER_TEXT_MAX_BYTES) return ok({ kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES });
  if (node.data) return ok({ kind: "binary" });
  return ok({ kind: "text", text: node.text ?? "" });
}

/** For the fixtures' own tests. */
export const FOLDER_FIXTURE_IDS = { book: WORKSPACE.polBook, zine: fid(K.workspace, 202) };
