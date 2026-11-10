// Skills (SKILL.md) and the skill helper.
import { createSkill, deleteSkill, getSkill, isUniqueViolation, listSkills, updateSkill } from "@polvo/db";
import {
  skillDraftInput,
  skillDraftResult,
  skillInputSchema,
  skillPatchSchema,
  skillSchema,
} from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../app.js";
import { skillDto } from "../dto/map.js";
import { inSpace, inSpaceTx } from "../http/context.js";
import { conflict, notFound } from "../http/errors.js";
import { rehashSkill } from "../market/service.js";
import { assistFailure } from "./agents.js";

const idParam = z.object({ id: z.uuid() });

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
    items: (await inSpace(req, (db) => listSkills(db))).map(skillDto),
  }));

  app.post("/api/skills", { schema: { body: skillInputSchema, response: { 201: skillSchema } } }, async (req, reply) => {
    try {
      const s = await inSpace(req, (db) => createSkill(db, req.body));
      return reply.code(201).send(skillDto(s));
    } catch (err) {
      throw nameTaken(err);
    }
  });

  app.get("/api/skills/:id", { schema: { params: idParam, response: { 200: skillSchema } } }, async (req) => {
    const s = await inSpace(req, (db) => getSkill(db, req.params.id));
    if (!s) throw notFound("That skill");
    return skillDto(s);
  });

  app.patch("/api/skills/:id", { schema: { params: idParam, body: skillPatchSchema, response: { 200: skillSchema } } }, async (req) => {
    try {
      const s = await inSpaceTx(req, async (db) => {
        const updated = await updateSkill(db, req.params.id, req.body);
        if (!updated) throw notFound("That skill");
        await rehashSkill(db, updated.id);
        return getSkill(db, updated.id);
      });
      return skillDto(s!);
    } catch (err) {
      throw nameTaken(err);
    }
  });

  app.delete("/api/skills/:id", { schema: { params: idParam } }, async (req, reply) => {
    const gone = await inSpace(req, (db) => deleteSkill(db, req.params.id));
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
