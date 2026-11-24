import type { Db } from "../db.js";
import { landlordFn } from "../scope.js";
import { sql } from "../sql.js";

/**
 * The landlord reads the API's BetterAuth hooks make. BetterAuth itself reaches its tables through
 * {@link import("../auth.js").authDatabase}; these are the app's own checks around it.
 */

/**
 * True while the bootstrap claim is open (no owner yet) and was made for `email`, compared
 * case-insensitively: the only sign-up AUTH-1 lets through.
 */
export const isBootstrapClaimOpenFor = landlordFn(async (db: Db, email: string): Promise<boolean> => {
  const row = await db.one(sql`
    SELECT id FROM bootstrap
    WHERE id = 1 AND owner_user_id IS NULL AND lower(user_email) = lower(${email})`);
  return row !== undefined;
});
