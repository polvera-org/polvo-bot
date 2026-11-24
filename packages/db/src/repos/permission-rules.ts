import { and, asc, eq, isNull as sqlIsNull } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { permissionRules } from "../schema/tenant.js";
import type { PermissionRuleScope } from "../schema/tenant.js";

/**
 * "Always allow" rules of the engine's `permission` tool, one table per space. A rule is one
 * harness tool and one subject (or a prefix ending in `*`), for one agent (`scope: 'agent'`) or
 * one workspace (`scope: 'workspace'`). The same rule twice is one row.
 */

export type PermissionRuleRow = typeof permissionRules.$inferSelect;

export interface PermissionRuleCreate {
  /** Kept when given (an import from the old file store); generated otherwise. */
  id?: string;
  scope: PermissionRuleScope;
  agentId: string | null;
  workspaceId: string | null;
  toolName: string;
  pattern: string;
  createdBy: string;
  createdAt?: Date;
}

export function listPermissionRules(db: TenantDb): Promise<PermissionRuleRow[]> {
  return db
    .select()
    .from(permissionRules)
    .orderBy(asc(permissionRules.createdAt), asc(permissionRules.id));
}

/**
 * Adds a rule. An identical rule (same scope, agent, workspace, tool and pattern) is not added
 * twice: the existing row comes back with `created: false`. Safe inside a transaction.
 */
export async function addPermissionRule(
  db: TenantDb,
  r: PermissionRuleCreate,
): Promise<{ rule: PermissionRuleRow; created: boolean }> {
  const [inserted] = await db
    .insert(permissionRules)
    .values({
      ...(r.id ? { id: r.id } : {}),
      scope: r.scope,
      agentId: r.agentId,
      workspaceId: r.workspaceId,
      toolName: r.toolName,
      pattern: r.pattern,
      createdBy: r.createdBy,
      ...(r.createdAt ? { createdAt: r.createdAt } : {}),
    })
    .onConflictDoNothing()
    .returning();
  if (inserted) return { rule: inserted, created: true };
  const [same] = await db
    .select()
    .from(permissionRules)
    .where(
      and(
        eq(permissionRules.scope, r.scope),
        r.agentId === null
          ? sqlIsNull(permissionRules.agentId)
          : eq(permissionRules.agentId, r.agentId),
        r.workspaceId === null
          ? sqlIsNull(permissionRules.workspaceId)
          : eq(permissionRules.workspaceId, r.workspaceId),
        eq(permissionRules.toolName, r.toolName),
        eq(permissionRules.pattern, r.pattern),
      ),
    );
  if (same) return { rule: same, created: false };
  // The conflict was on the id (an import run twice): that row is the rule.
  const [byId] = r.id
    ? await db.select().from(permissionRules).where(eq(permissionRules.id, r.id))
    : [];
  if (byId) return { rule: byId, created: false };
  throw new Error("insert permission_rules conflicted but no matching rule was found");
}

export async function removePermissionRule(db: TenantDb, id: string): Promise<boolean> {
  const rows = await db
    .delete(permissionRules)
    .where(eq(permissionRules.id, id))
    .returning({ id: permissionRules.id });
  return rows.length > 0;
}
