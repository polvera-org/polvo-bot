import { z } from "zod";

import { actorKind, isoDate } from "./common.js";

/**
 * Skill definitions (SKILL.md): single source for API validation and web types.
 * Ported from ref-a `packages/shared/src/definitions.ts` (split from agents, one file per domain).
 */

/** SKILL.md frontmatter `name`: lowercase words joined by single hyphens. */
export const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Max SKILL.md body. */
export const SKILL_BODY_MAX = 100_000;

/**
 * Most support files a skill may carry beside its SKILL.md. The same limit as the Market's
 * (`packages/bundles/src/load.ts`), which `shared` does not import; a bundles test keeps the
 * two equal, with the total and path caps below.
 */
export const SKILL_FILES_MAX = 64;
/** Largest total of a skill's support files, in UTF-8 bytes: stored with the skill, written for every run. */
export const SKILL_FILES_MAX_BYTES = 1024 * 1024;

/** One file or folder name in a support file's path: the bundle loader's rule. */
const SKILL_FILE_SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/**
 * Longest support file path, in characters. Names are ASCII (the rule above), so this also keeps
 * every file or folder name under the 255 bytes a file system allows (ENAMETOOLONG otherwise).
 */
export const SKILL_FILE_PATH_MAX = 255;
/** How much of a refused path a message quotes: an over-long one is cut, not echoed whole. */
const QUOTED_PATH_MAX = 80;

/** A UTF-16 half with no partner: not text, and no UTF-8 file can hold it. */
const LONE_SURROGATE_RE = /\p{Cs}/u;

const utf8 = new TextEncoder();
/** Size of a string in UTF-8, the size a support file has on disk. */
export const utf8Bytes = (s: string): number => utf8.encode(s).byteLength;

/** Why a support file's path is refused, or null. */
function skillFilePathProblem(path: string): string | null {
  if (path.length > SKILL_FILE_PATH_MAX) return `is longer than ${SKILL_FILE_PATH_MAX} characters`;
  if (path.includes("\0")) return "has a NUL character";
  if (path.includes("\\")) return 'has a backslash; separate folders with "/"';
  if (path.startsWith("/")) return "must be relative to the skill's folder";
  const segments = path.split("/");
  if (segments.some((s) => s === "")) return "has an empty folder or file name";
  if (segments.some((s) => s === "." || s === "..")) return 'may not use "." or ".."';
  if (!segments.every((s) => SKILL_FILE_SEGMENT_RE.test(s)))
    return 'file and folder names may only use letters, digits, ".", "-" and "_", and may not start with "." or "-"';
  // A folder by that name would collide with SKILL.md too, on a file system that ignores case.
  if (segments[0]!.toLowerCase() === "skill.md")
    return segments.length === 1 ? "is the skill's own SKILL.md (its body)" : "is inside a folder named like the skill's SKILL.md";
  return null;
}

/** A support file as written: its path in the skill's folder and its text. */
export const skillFileSchema = z.object({ path: z.string(), content: z.string() });
export type SkillFileInput = z.infer<typeof skillFileSchema>;

/** A path as a refusal quotes it: in JSON quotes, cut short when it is very long. */
const quotePath = (path: string): string =>
  path.length > QUOTED_PATH_MAX ? `${JSON.stringify(path.slice(0, QUOTED_PATH_MAX))}…` : JSON.stringify(path);

/**
 * A skill's whole set of support files, checked with the bundle loader's rules plus what a run
 * needs to write them all: no path that is also a folder of another, and no two paths that differ
 * only in case (paths are compared lowercased, as a file system that ignores case sees them). A
 * refusal names the path. Kept sorted by path, the loader's order, so the same set always hashes
 * the same.
 */
const skillFilesSchema = z
  .array(skillFileSchema)
  .superRefine((files, ctx) => {
    /** Lowercased paths of the files so far, and of every folder they sit in. */
    const seenFiles = new Set<string>();
    const seenFolders = new Set<string>();
    let total = 0;
    for (const [i, f] of files.entries()) {
      const name = quotePath(f.path);
      const refuse = (message: string, at: (string | number)[] = [i, "path"]) =>
        ctx.addIssue({ code: "custom", path: at, message: `Support file ${name} ${message}.` });
      if (i === SKILL_FILES_MAX) {
        refuse(`is one too many: a skill has at most ${SKILL_FILES_MAX} support files`);
        return;
      }
      const problem = skillFilePathProblem(f.path);
      if (problem) refuse(problem);
      else {
        const lower = f.path.toLowerCase();
        const folders = lower.split("/").slice(0, -1).map((_, n, segs) => segs.slice(0, n + 1).join("/"));
        if (seenFiles.has(lower)) refuse("is given twice (paths are compared without regard to case)");
        else if (seenFolders.has(lower)) refuse("is also the folder of another support file");
        else if (folders.some((d) => seenFiles.has(d))) refuse("is inside a folder that is also a support file");
        seenFiles.add(lower);
        for (const d of folders) seenFolders.add(d);
      }
      if (f.content.includes("\0")) refuse("has a NUL character in its content", [i, "content"]);
      else if (LONE_SURROGATE_RE.test(f.content)) refuse("is not valid text (a lone surrogate)", [i, "content"]);
      total += utf8Bytes(f.content);
      if (total > SKILL_FILES_MAX_BYTES) {
        refuse(`takes the support files over ${SKILL_FILES_MAX_BYTES} bytes in all`, [i, "content"]);
        return;
      }
    }
  })
  .overwrite((files) => [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));

const skillFields = {
  name: z.string().trim().min(1).max(64).regex(SKILL_NAME_RE, "lowercase letters, digits, hyphens"),
  description: z.string().trim().min(1).max(1024),
  /** SKILL.md body (markdown), frontmatter stripped. */
  body: z.string().max(SKILL_BODY_MAX),
  /** Support files beside SKILL.md (`references/`, `scripts/`, `assets/`). Given on a patch, they replace the whole set. */
  files: skillFilesSchema,
};

export const skillInputSchema = z.object({
  ...skillFields,
  body: skillFields.body.default(""),
  files: skillFields.files.default([]),
});
export type SkillInput = z.infer<typeof skillInputSchema>;
export type SkillCreateInput = z.input<typeof skillInputSchema>;

/** `POST /skills/:id/duplicate`: the copy's name; the server copies the rest, support files included. */
export const skillDuplicateInput = z.object({ name: skillFields.name });
export type SkillDuplicateInput = z.infer<typeof skillDuplicateInput>;

/** Absent fields are kept: no `files` keeps the support files, `files: []` clears them. */
export const skillPatchSchema = z
  .object(skillFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });
export type SkillPatch = z.input<typeof skillPatchSchema>;

/** A support file as every response lists it: path and UTF-8 size, never the content. */
export const skillFileInfoSchema = z.object({ path: z.string(), bytes: z.number().int().nonnegative() });
export type SkillFileInfo = z.infer<typeof skillFileInfoSchema>;

export const skillSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  body: z.string(),
  files: z.array(skillFileInfoSchema),
  isBundled: z.boolean(),
  bundledVersion: z.string().nullable(),
  /** A bundled (marketplace) skill the owner has changed since it was added. Provisional. */
  editedSinceInstall: z.boolean().optional(),
  createdByKind: actorKind,
  createdById: z.string(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type SkillDto = z.infer<typeof skillSchema>;

/**
 * "Help me write it": the owner's answers to three or four plain questions. Every one is optional
 * except the first. Provisional (the real helper needs a model key; see `POST /skill-editor/draft`).
 */
export const skillDraftInput = z.object({
  /** What should the agent be able to do? */
  purpose: z.string().trim().min(1).max(400),
  /** What does a good result look like? */
  goodResult: z.string().trim().max(600).default(""),
  /** Rules, or things to avoid. */
  rules: z.string().trim().max(600).default(""),
  /** An example, if there is one. */
  example: z.string().trim().max(2000).default(""),
});
export type SkillDraftInput = z.input<typeof skillDraftInput>;

/** What the helper sends back: a whole first version for the owner to accept, edit or discard. */
export const skillDraftResult = z.object({
  name: z.string(),
  description: z.string(),
  body: z.string(),
  /** One plain sentence on what was written and from what. */
  summary: z.string(),
});
export type SkillDraftResult = z.infer<typeof skillDraftResult>;

/**
 * One of an agent's skills as the composer offers it after "/": `GET /agents/:id/skills`. The
 * name is what is typed (`/<name>`); the body stays on the server.
 */
export const agentSkillSchema = z.object({ name: z.string(), description: z.string() });
export type AgentSkillDto = z.infer<typeof agentSkillSchema>;
