import { randomBytes, randomUUID } from "node:crypto";

import { provisionSpace, withLandlordDb } from "../src/index.js";
import type { TenantContext } from "../src/index.js";
import { user } from "../src/schema/landlord.js";

/** A space (and owner) in whatever database the open pool points at. */
export async function openTestSpaceIn(slug: string): Promise<TenantContext> {
  const userId = `test_${randomUUID()}`;
  await withLandlordDb((db) =>
    db.insert(user).values({ id: userId, name: "T", email: `${userId}@test.invalid` }),
  );
  const space = await provisionSpace({
    name: slug,
    slug: `${slug}-${randomBytes(4).toString("hex")}`,
    ownerUserId: userId,
  });
  return { spaceId: space.id, schemaName: space.schemaName };
}
