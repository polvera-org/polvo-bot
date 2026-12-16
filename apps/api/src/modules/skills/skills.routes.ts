// Skills (SKILL.md) and the skill helper.
import { createSkill, deleteSkill, getSkill, inAgentsTx, isUniqueViolation, listSkills } from "@polvo/db";
import {
  SKILL_BODY_MAX,
  SKILL_FILES_MAX_BYTES,
  skillDraftInput,
  skillDraftResult,
  skillDuplicateInput,
  skillInputSchema,
  skillPatchSchema,
  skillSchema,
} from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { skillDto } from "../../dto/map.js";
import { spaceOf } from "../../http/context.js";
import { assistFailure, conflict, notFound } from "../../http/errors.js";
import { rehashSkill } from "../../market/service.js";

const idParam = z.object({ id: z.uuid() });

/**
 * A skill with its support files, as JSON: room for the most a skill may hold (1 MiB of files and
 * the body) even when every character escapes to six (`\u0000`), so a refusal is the schema's 400
 * naming the file, never a bare 413. The app's default is 1 MiB.
 */
const SKILL_REQUEST_LIMIT = 6 * (SKILL_FILES_MAX_BYTES + SKILL_BODY_MAX) + 64 * 1024;

const nameTaken = (err: unknown) => {
  if (isUniqueViolation(err)) return conflict("A skill with that name exists already.");
  return err;
};

/** A skill name from the owner's words: lowercase words joined by hyphens, at most five. */
export const skillNameFrom = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 64) || "new-skill";

export function skillRoutes(app: ZApp, ctx: RouteContext): void {
  app.get("/api/skills", { schema: { response: { 200: z.object({ items: z.array(skillSchema) }) } } }, async (req) => ({
    items: (await listSkills(spaceOf(req))).map(skillDto),
  }));

  app.post("/api/skills", { bodyLimit: SKILL_REQUEST_LIMIT, schema: { body: skillInputSchema, response: { 201: skillSchema } } }, async (req, reply) => {
    try {
      const s = await createSkill(spaceOf(req), req.body);
      return reply.code(201).send(skillDto(s));
    } catch (err) {
      throw nameTaken(err);
    }
  });

  // A copy under a new name, support files included: the client never sees their content, so the
  // server copies them. Checked as a new skill is, so a stored path that breaks today's rules is
  // refused (400 naming it), not carried on; the copy is the owner's own, not a Market skill.
  app.post("/api/skills/:id/duplicate", { schema: { params: idParam, body: skillDuplicateInput, response: { 201: skillSchema } } }, async (req, reply) => {
    const from = await getSkill(spaceOf(req), req.params.id);
    if (!from) throw notFound("That skill");
    const input = skillInputSchema.parse({ name: req.body.name, description: from.description, body: from.body, files: from.files });
    try {
      const s = await createSkill(spaceOf(req), input);
      return reply.code(201).send(skillDto(s));
    } catch (err) {
      throw nameTaken(err);
    }
  });

  app.get("/api/skills/:id", { schema: { params: idParam, response: { 200: skillSchema } } }, async (req) => {
    const s = await getSkill(spaceOf(req), req.params.id);
    if (!s) throw notFound("That skill");
    return skillDto(s);
  });

  app.patch("/api/skills/:id", { bodyLimit: SKILL_REQUEST_LIMIT, schema: { params: idParam, body: skillPatchSchema, response: { 200: skillSchema } } }, async (req) => {
    try {
      const s = await inAgentsTx(spaceOf(req), async (tx) => {
        const updated = await tx.updateSkill(req.params.id, req.body);
        if (!updated) throw notFound("That skill");
        await rehashSkill(tx, updated.id);
        return tx.getSkill(updated.id);
      });
      return skillDto(s!);
    } catch (err) {
      throw nameTaken(err);
    }
  });

  app.delete("/api/skills/:id", { schema: { params: idParam } }, async (req, reply) => {
    const gone = await deleteSkill(spaceOf(req), req.params.id);
    if (!gone) throw notFound("That skill");
    return reply.code(204).send();
  });

  app.post("/api/skill-editor/draft", { schema: { body: skillDraftInput, response: { 200: skillDraftResult } } }, async (req) => {
    const b = req.body;
    const name = skillNameFrom(b.purpose);
    const notes = [b.rules && `Rules: ${b.rules}`, b.example && `Example: ${b.example}`].filter(Boolean).join("\n\n");
    const r = await ctx.deps.assist.draftSkill({
      name,
      purpose: b.purpose,
      ...(b.goodResult ? { triggers: b.goodResult } : {}),
      ...(notes ? { notes } : {}),
    });
    if (!r.ok) throw assistFailure(r);
    return {
      name,
      description: b.purpose.slice(0, 1024),
      body: r.text,
      summary: "A first version from what you said it should do.",
    };
  });
}
