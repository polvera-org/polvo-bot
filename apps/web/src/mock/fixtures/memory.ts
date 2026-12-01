import type { MemoryFileChange, MemoryFolderFile } from "@polvo/shared";

import type { AgentMemoryRow, RunMemoryRow } from "../domains/memory";
import type { RunRow } from "../types";
import { rid } from "./chat";
import { AGENT, ago, SPACE } from "./ids";

/**
 * Agent memory in the demo (agent memory design, phase 2):
 *
 * - **Lesson Writer**, "Context window lesson outline": the first run wrote to its memory (notes
 *   edited and added, a picture, a private file, one file too large to show, and more files than
 *   are listed); the second run's change was already undone.
 * - **Shop Assistant**, "Listings for the new mugs": its first run's change cannot be undone
 *   cleanly (the folder changed since in the same place).
 * - Folders for both, read-only on their pages; every other agent has none yet.
 */

const sha = (seed: string) => seed.repeat(40).slice(0, 40);

const patch = (path: string, lines: string[]) =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...lines, ""].join("\n");

const file = (o: Partial<MemoryFileChange> & Pick<MemoryFileChange, "path">): MemoryFileChange => ({
  status: "modified",
  additions: 0,
  deletions: 0,
  binary: false,
  hidden: false,
  patch: null,
  truncated: false,
  ...o,
});

const lessonFiles: MemoryFileChange[] = [
  file({
    path: "MEMORY.md",
    additions: 2,
    deletions: 1,
    patch: patch("MEMORY.md", [
      "@@ -1,3 +1,4 @@",
      " # Lesson Writer",
      "-- Lessons run about 20 minutes.",
      "+- Lessons run about 15 minutes. Sam wants three beats at most.",
      "+- See notes/style.md for the house style.",
    ]),
  }),
  file({
    path: "notes/style.md",
    status: "added",
    additions: 3,
    patch: patch("notes/style.md", [
      "@@ -0,0 +1,3 @@",
      "+# House style",
      "+- Short sentences. No exclamation marks.",
      "+- One example per idea.",
    ]),
  }),
  file({ path: "notes/diagram.png", status: "added", binary: true }),
  file({ path: "notes/.env", status: "added", hidden: true, additions: 1 }),
  file({ path: "notes/transcript.md", status: "added", additions: 4210, truncated: true }),
];

export interface MemorySeed {
  runs: RunMemoryRow[];
  folders: AgentMemoryRow[];
}

/** The memory commits and folders; sets `memory` on the runs they belong to. */
export function memory(runs: RunRow[]): MemorySeed {
  const rows: RunMemoryRow[] = [
    {
      id: rid(203, 0),
      spaceId: SPACE.polvera,
      runId: rid(203, 0),
      agentId: AGENT.polLesson,
      sha: sha("a1"),
      folder: "lesson-writer",
      files: lessonFiles,
      total: lessonFiles.length + 2,
      additions: lessonFiles.reduce((n, f) => n + f.additions, 0),
      deletions: lessonFiles.reduce((n, f) => n + f.deletions, 0),
      truncated: true,
      undoSha: null,
    },
    {
      id: rid(203, 1),
      spaceId: SPACE.polvera,
      runId: rid(203, 1),
      agentId: AGENT.polLesson,
      sha: sha("b2"),
      folder: "lesson-writer",
      files: [
        file({
          path: "MEMORY.md",
          additions: 1,
          patch: patch("MEMORY.md", ["@@ -3,0 +4 @@", "+- Sam prefers bullet points."]),
        }),
      ],
      total: 1,
      additions: 1,
      deletions: 0,
      truncated: false,
      undoSha: sha("c3"),
    },
    {
      id: rid(101, 0),
      spaceId: SPACE.cobu,
      runId: rid(101, 0),
      agentId: AGENT.cobuShop,
      sha: sha("d4"),
      folder: "shop-assistant",
      files: [
        file({
          path: "MEMORY.md",
          status: "added",
          additions: 2,
          patch: patch("MEMORY.md", [
            "@@ -0,0 +1,2 @@",
            "+# Shop Assistant",
            "+- Mugs are listed by glaze, then size.",
          ]),
        }),
      ],
      total: 1,
      additions: 2,
      deletions: 0,
      truncated: false,
      undoSha: null,
      conflict: ["MEMORY.md"],
    },
  ];
  for (const r of rows) {
    const run = runs.find((x) => x.id === r.runId);
    if (run) run.memory = { files: r.total, undone: r.undoSha !== null };
  }
  const f = (path: string, bytes: number, hoursAgo: number): MemoryFolderFile => ({
    path,
    bytes,
    modifiedAt: ago(0, hoursAgo),
  });
  return {
    runs: rows,
    folders: [
      {
        id: AGENT.polLesson,
        spaceId: SPACE.polvera,
        files: [
          f("MEMORY.md", 1840, 29),
          f("notes/diagram.png", 48_213, 30),
          f("notes/style.md", 412, 30),
          f("notes/transcript.md", 1_203_442, 30),
        ],
        truncated: false,
      },
      {
        id: AGENT.cobuShop,
        spaceId: SPACE.cobu,
        files: [f("MEMORY.md", 96, 26)],
        truncated: false,
      },
    ],
  };
}
