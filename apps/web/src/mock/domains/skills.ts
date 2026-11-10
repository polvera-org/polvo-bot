import { skillInputSchema, skillPatchSchema } from "@polvo/shared";

import { OWNER } from "../fixtures";
import { conflict, parse, route } from "../http";
import { strip, T, type AgentRow, type SkillRow } from "../types";
import { getInSpace, inSpace, items } from "./util";

export const routes = [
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

  route("PATCH", "/skills/:id", (ctx) => {
    const skill = getInSpace<SkillRow>(ctx, T.skills, ctx.params.id ?? "", "Skill");
    const v = parse(skillPatchSchema, ctx.body);
    if (
      v.name &&
      inSpace<SkillRow>(ctx, T.skills).some((s) => s.name === v.name && s.id !== skill.id)
    )
      throw conflict(`A skill called "${v.name}" already exists`);
    return strip(
      ctx.db.table<SkillRow>(T.skills).update(skill.id, { ...v, updatedAt: ctx.now() }) ?? skill,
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
