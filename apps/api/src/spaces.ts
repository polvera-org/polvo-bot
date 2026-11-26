// Spaces on the host: the `SpaceRef` of a row, and a new space with a free slug, opened in every
// package. Setup, the spaces routes, the settings routes, boot, purge and push notices use them.
import { isUniqueViolation, provisionSpace } from "@polvo/db";
import type { Space } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";

import type { RouteContext } from "./app.js";
import { ApiError } from "./http/errors.js";

export const slugify = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "space";

export const spaceRefOf = (s: Space): SpaceRef => ({
  id: s.id,
  schemaName: s.schemaName,
  slug: s.slug,
  timezone: s.timezone,
});

/** Creates a space with a free slug (`name`, `name-2`, …) and opens it in every package. */
export async function createSpace(
  ctx: RouteContext,
  input: { name: string; ownerUserId: string; timeZone?: string | undefined },
): Promise<Space> {
  const base = slugify(input.name);
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    try {
      const space = await provisionSpace({
        name: input.name,
        slug,
        ownerUserId: input.ownerUserId,
        ...(input.timeZone ? { timezone: input.timeZone } : {}),
      });
      await ctx.deps.spaces.open(spaceRefOf(space));
      return space;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new ApiError("conflict", "Pick another name for the space.");
}
