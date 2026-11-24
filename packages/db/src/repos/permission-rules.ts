import { ts } from "../codec.js";
import type { Db } from "../db.js";
import type { PermissionRuleScope } from "../schema/tenant.js";
import { spaceFn } from "../scope.js";
import { sql } from "../sql.js";
import { at, insertValues, newId, strN } from "./sql-write.js";
import type { Raw } from "./sql-write.js";

/**
 * "Always allow" rules of the engine's `permission` tool, one table per space. A rule is one
 * harness tool and one subject (or a prefix ending in `*`), for one agent (`scope: 'agent'`) or
 * one workspace (`scope: 'workspace'`). The same rule twice is one row.
 */

export interface PermissionRuleRow {
  id: string;
  scope: string;
  agentId: string | null;
  workspaceId: string | null;
  toolName: string;
  pattern: string;
  createdBy: string;
  createdAt: Date;
}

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

const toRule = (r: Raw): PermissionRuleRow => ({
  id: r.id as string,
  scope: r.scope as string,
  agentId: strN(r.agent_id),
  workspaceId: strN(r.workspace_id),
  toolName: r.tool_name as string,
  pattern: r.pattern as string,
  createdBy: r.created_by as string,
  createdAt: at(r.created_at),
});

async function listPermissionRulesImpl(db: Db): Promise<PermissionRuleRow[]> {
  return (await db.all(sql`SELECT * FROM permission_rules ORDER BY created_at, id`)).map(toRule);
}

/** `col = v`, or `col IS NULL` for null. */
const eqOrNull = (col: string, v: string | null) =>
  v === null ? sql`${sql.id(col)} IS NULL` : sql`${sql.id(col)} = ${v}`;

/**
 * Adds a rule. An identical rule (same scope, agent, workspace, tool and pattern) is not added
 * twice: the existing row comes back with `created: false`. Safe inside a transaction.
 */
async function addPermissionRuleImpl(
  db: Db,
  r: PermissionRuleCreate,
): Promise<{ rule: PermissionRuleRow; created: boolean }> {
  const values = insertValues({
    id: r.id ?? newId(),
    scope: r.scope,
    agent_id: r.agentId,
    workspace_id: r.workspaceId,
    tool_name: r.toolName,
    pattern: r.pattern,
    created_by: r.createdBy,
    created_at: ts.enc(r.createdAt ?? new Date(), db.kind),
  });
  const inserted = await db.one(
    sql`INSERT INTO permission_rules ${values} ON CONFLICT DO NOTHING RETURNING *`,
  );
  if (inserted) return { rule: toRule(inserted), created: true };
  const same = await db.one(
    sql`SELECT * FROM permission_rules
        WHERE scope = ${r.scope} AND ${eqOrNull("agent_id", r.agentId)}
          AND ${eqOrNull("workspace_id", r.workspaceId)}
          AND tool_name = ${r.toolName} AND pattern = ${r.pattern}`,
  );
  if (same) return { rule: toRule(same), created: false };
  // The conflict was on the id (an import run twice): that row is the rule.
  const byId = r.id ? await db.one(sql`SELECT * FROM permission_rules WHERE id = ${r.id}`) : undefined;
  if (byId) return { rule: toRule(byId), created: false };
  throw new Error("insert permission_rules conflicted but no matching rule was found");
}

async function removePermissionRuleImpl(db: Db, id: string): Promise<boolean> {
  return (await db.run(sql`DELETE FROM permission_rules WHERE id = ${id}`)).changes > 0;
}

export const listPermissionRules = spaceFn(listPermissionRulesImpl);
export const addPermissionRule = spaceFn(addPermissionRuleImpl);
export const removePermissionRule = spaceFn(removePermissionRuleImpl);
