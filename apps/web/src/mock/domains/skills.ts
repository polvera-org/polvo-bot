import {
  skillDraftInput,
  skillDuplicateInput,
  skillInputSchema,
  skillPatchSchema,
  utf8Bytes,
} from "@polvo/shared";
import type { SkillFileInput } from "@polvo/shared";

import { OWNER } from "../fixtures";
import { conflict, HttpError, parse, route } from "../http";
import { strip, T, type AgentRow, type SkillRow } from "../types";
import { isHelperAvailable } from "./agentHelp";
import { getInSpace, inSpace, items, slugify } from "./util";

const sentence = (t: string) => {
  const x = t
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "");
  return x ? x[0]!.toUpperCase() + x.slice(1) : x;
};
/** Support files as the API answers them: path and UTF-8 size, the content left out. */
const fileInfo = (files: SkillFileInput[]): SkillRow["files"] =>
  files.map((f) => ({ path: f.path, bytes: utf8Bytes(f.content) }));

const lower = (t: string) => (t ? t[0]!.toLowerCase() + t.slice(1) : t);
const bullets = (t: string) =>
  t
    .split(/\n|;|(?<=\.)\s+/)
    .map((l) => l.replace(/^[-*\d.)\s]+/, "").trim())
    .filter(Boolean)
    .map((l) => `- ${sentence(l)}.`);

/** Stand-in for the real writing helper: a plausible draft from the answers, no model. */
function draftSkillFrom(v: ReturnType<typeof skillDraftInput.parse>) {
  const purpose = sentence(v.purpose);
  const title = purpose.split(/\s+/).slice(0, 5).join(" ");
  const out = [
    `# ${title}`,
    "",
    `${purpose}.`,
    "",
    "## Steps",
    "1. Read the request and say back, in one line, what you are about to do.",
    "2. Do the work in small steps, checking each against what a good result looks like.",
    "3. Finish with what you did and anything that still needs the owner.",
  ];
  if (v.goodResult) out.push("", "## A good result", ...bullets(v.goodResult));
  if (v.rules) out.push("", "## Rules", ...bullets(v.rules));
  if (v.example) out.push("", "## Example", "", v.example.trim());
  return {
    name: slugify(title).split("-").slice(0, 4).join("-") || "new-skill",
    description: `Use this when you need to ${lower(purpose).replace(/^to\s+/, "")}.`,
    body: out.join("\n") + "\n",
    summary: `Written from your answers${v.example ? ", with your example kept as it was" : ""}.`,
  };
}

export const routes = [
  route("POST", "/skill-editor/draft", async (ctx) => {
    const v = parse(skillDraftInput, ctx.body);
    await new Promise<void>((done) => ctx.later(900, done));
    if (!isHelperAvailable())
      throw new HttpError("not_configured", "Writing help needs a key that has not been set up.");
    return draftSkillFrom(v);
  }),

  route("GET", "/skills", (ctx) =>
    items(inSpace<SkillRow>(ctx, T.skills).sort((a, b) => a.name.localeCompare(b.name))),
  ),

  route("GET", "/skills/:id", (ctx) =>
    strip(getInSpace<SkillRow>(ctx, T.skills, ctx.params.id ?? "", "Skill")),
  ),

  route(
    "POST",
    "/skills",
    (ctx) => {
      const v = parse(skillInputSchema, ctx.body);
      if (inSpace<SkillRow>(ctx, T.skills).some((s) => s.name === v.name))
        throw conflict(`A skill called "${v.name}" already exists`);
      const now = ctx.now();
      return strip(
        ctx.db.table<SkillRow>(T.skills).insert({
          ...v,
          files: fileInfo(v.files),
          id: ctx.uuid(),
          spaceId: ctx.space(),
          isBundled: false,
          bundledVersion: null,
          createdByKind: "user",
          createdById: OWNER.id,
          createdAt: now,
          updatedAt: now,
        }),
      );
    },
    201,
  ),

  // As the API: a copy of the page and its support files (paths and sizes here), the owner's own.
  route(
    "POST",
    "/skills/:id/duplicate",
    (ctx) => {
      const from = getInSpace<SkillRow>(ctx, T.skills, ctx.params.id ?? "", "Skill");
      const { name } = parse(skillDuplicateInput, ctx.body);
      if (inSpace<SkillRow>(ctx, T.skills).some((s) => s.name === name))
        throw conflict(`A skill called "${name}" already exists`);
      const now = ctx.now();
      return strip(
        ctx.db.table<SkillRow>(T.skills).insert({
          id: ctx.uuid(),
          spaceId: ctx.space(),
          name,
          description: from.description,
          body: from.body,
          files: from.files.map((f) => ({ ...f })),
          isBundled: false,
          bundledVersion: null,
          createdByKind: "user",
          createdById: OWNER.id,
          createdAt: now,
          updatedAt: now,
        }),
      );
    },
    201,
  ),

  route("PATCH", "/skills/:id", (ctx) => {
    const skill = getInSpace<SkillRow>(ctx, T.skills, ctx.params.id ?? "", "Skill");
    const v = parse(skillPatchSchema, ctx.body);
    if (
      v.name &&
      inSpace<SkillRow>(ctx, T.skills).some((s) => s.name === v.name && s.id !== skill.id)
    )
      throw conflict(`A skill called "${v.name}" already exists`);
    const { files, ...fields } = v;
    // As the API's content hash: only a real change marks a Market skill edited. The mock keeps
    // paths and sizes, not content, so files count as unchanged when those match.
    const newFiles = files !== undefined ? fileInfo(files) : undefined;
    const edited =
      skill.isBundled &&
      ((fields.body !== undefined && fields.body !== skill.body) ||
        (fields.description !== undefined && fields.description !== skill.description) ||
        (newFiles !== undefined && JSON.stringify(newFiles) !== JSON.stringify(skill.files)));
    return strip(
      ctx.db.table<SkillRow>(T.skills).update(skill.id, {
        ...fields,
        ...(newFiles !== undefined ? { files: newFiles } : {}),
        ...(edited ? { editedSinceInstall: true } : {}),
        updatedAt: ctx.now(),
      }) ?? skill,
    );
  }),

  route("DELETE", "/skills/:id", (ctx) => {
    const skill = getInSpace<SkillRow>(ctx, T.skills, ctx.params.id ?? "", "Skill");
    ctx.db.table<SkillRow>(T.skills).remove(skill.id);
    const agents = ctx.db.table<AgentRow>(T.agents);
    for (const a of inSpace<AgentRow>(ctx, T.agents))
      if (a.skills.includes(skill.id))
        agents.update(a.id, { skills: a.skills.filter((s) => s !== skill.id) });
    return undefined;
  }),
];
