// Allow rules for the `permission` tool: what the owner chose to "always allow" from an approval
// card. A rule is narrow by construction: one tool, one subject (a command, a path, a URL), for
// one agent or for one workspace. The default store is the space's `permission_rules` table;
// rules an earlier version kept in a file per space are imported from it once.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

import { addPermissionRule, listPermissionRules, removePermissionRule } from "@polvo/db";
import type { PermissionRuleRow } from "@polvo/db";
import path from "node:path";

import type { SpaceRef } from "@polvo/kernel";
import { KeyedMutex } from "@polvo/workspaces";

import { canonicalJson } from "../core/canonical.js";

export interface PermissionRule {
  id: string;
  /** `agent`: this agent, in any folder. `workspace`: any agent, in this workspace. */
  scope: "agent" | "workspace";
  agentId: string | null;
  workspaceId: string | null;
  /** The harness's own tool name: `Bash`, `Read`, `WebFetch`. */
  toolName: string;
  /** The exact subject, or a prefix ending in `*`. */
  pattern: string;
  createdBy: string;
  createdAt: string;
}

export type NewPermissionRule = Omit<PermissionRule, "id" | "createdAt">;

export interface PermissionRuleStore {
  list(space: SpaceRef): Promise<PermissionRule[]>;
  add(space: SpaceRef, rule: NewPermissionRule): Promise<PermissionRule>;
  remove(space: SpaceRef, id: string): Promise<boolean>;
}

export interface PermissionQuery {
  agentId: string;
  workspaceId: string | null;
  toolName: string;
  subject: string;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** What a rule is matched against: the command, the path, the URL, else the whole input. */
export function permissionSubject(toolName: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const picked =
    str(i.command) ??
    str(i.file_path) ??
    str(i.notebook_path) ??
    str(i.path) ??
    str(i.url) ??
    str(i.query) ??
    str(i.pattern);
  return picked ?? `${toolName} ${JSON.stringify(canonicalJson(input ?? null))}`;
}

// A prefix rule must not be a way to smuggle a second command or climb out of a folder: what
// follows the approved prefix may not contain shell control characters or a `..` path segment.
const UNSAFE_REMAINDER = /[;&|`$<>\n\r\\(){}]|(^|\/)\.\.(\/|$)/;

/** Throws for a pattern that would allow too much. */
export function assertRulePattern(pattern: string): void {
  if (pattern.trim() === "") throw new Error("An allow rule needs a pattern.");
  if (pattern.length > 4096) throw new Error("That pattern is too long.");
  const stars = pattern.split("*").length - 1;
  if (stars > 1 || (stars === 1 && !pattern.endsWith("*")))
    throw new Error("A pattern may contain one * and only at the end.");
  if (stars === 1 && pattern.slice(0, -1).trim().length < 2)
    throw new Error("That pattern would allow everything.");
}

export function patternMatches(pattern: string, subject: string): boolean {
  if (!pattern.endsWith("*")) return pattern === subject;
  const prefix = pattern.slice(0, -1);
  if (!subject.startsWith(prefix)) return false;
  return !UNSAFE_REMAINDER.test(subject.slice(prefix.length));
}

export function ruleMatches(rule: PermissionRule, q: PermissionQuery): boolean {
  if (rule.toolName !== q.toolName) return false;
  if (rule.scope === "agent" ? rule.agentId !== q.agentId : rule.workspaceId !== q.workspaceId)
    return false;
  if (rule.scope === "workspace" && rule.workspaceId === null) return false;
  return patternMatches(rule.pattern, q.subject);
}

/**
 * Whether the known rules allow a call. `chain` is every agent the run works for: its own alone
 * for a run of its own; for a delegated run, the callers from the root down and then the helper
 * (DEL-4: a helper may do what its own agent and its callers may do, nothing more). An agent's
 * rule applies only if every agent in the chain has a matching one; a workspace rule applies to
 * any agent. `null`: the chain is unknown, so only workspace rules apply.
 */
export function rulesAllow(
  rules: PermissionRule[],
  q: Omit<PermissionQuery, "agentId">,
  chain: string[] | null,
): boolean {
  if (rules.some((r) => r.scope === "workspace" && ruleMatches(r, { ...q, agentId: "" })))
    return true;
  if (!chain || chain.length === 0) return false;
  return chain.every((agentId) =>
    rules.some((r) => r.scope === "agent" && ruleMatches(r, { ...q, agentId })),
  );
}

function parseRules(text: string): PermissionRule[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // ignore: a file that is not JSON holds no rules
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is PermissionRule => {
    const x = r as Partial<PermissionRule> | null;
    return (
      !!x &&
      typeof x.id === "string" &&
      (x.scope === "agent" || x.scope === "workspace") &&
      typeof x.toolName === "string" &&
      typeof x.pattern === "string"
    );
  });
}

/**
 * Rules in one JSON file per space, mode 0600, replaced atomically. The file sits under the
 * data directory where only the host can read it; an agent cannot grant itself a rule.
 */
export function createFileRuleStore(fileOf: (space: SpaceRef) => string): PermissionRuleStore {
  const locks = new KeyedMutex();
  const read = async (file: string): Promise<PermissionRule[]> => {
    try {
      return parseRules(await readFile(file, "utf8"));
    } catch {
      // ignore: no file yet holds no rules
      return [];
    }
  };
  const write = async (file: string, rules: PermissionRule[]): Promise<void> => {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(rules, null, 2), { mode: 0o600 });
    await rename(tmp, file);
  };
  return {
    list: (space) => read(fileOf(space)),
    async add(space, rule) {
      assertRulePattern(rule.pattern);
      const file = fileOf(space);
      return locks.run(file, async () => {
        const rules = await read(file);
        const same = rules.find(
          (r) =>
            r.scope === rule.scope &&
            r.agentId === rule.agentId &&
            r.workspaceId === rule.workspaceId &&
            r.toolName === rule.toolName &&
            r.pattern === rule.pattern,
        );
        if (same) return same;
        const added: PermissionRule = {
          ...rule,
          id: randomUUID(),
          createdAt: new Date().toISOString(),
        };
        await write(file, [...rules, added]);
        return added;
      });
    },
    remove(space, id) {
      const file = fileOf(space);
      return locks.run(file, async () => {
        const rules = await read(file);
        const kept = rules.filter((r) => r.id !== id);
        if (kept.length === rules.length) return false;
        await write(file, kept);
        return true;
      });
    },
  };
}

/** Rules kept in memory. For tests and for hosts that bring their own persistence. */
export function createMemoryRuleStore(): PermissionRuleStore {
  const bySpace = new Map<string, PermissionRule[]>();
  return {
    list: (space) => Promise.resolve([...(bySpace.get(space.id) ?? [])]),
    // eslint-disable-next-line @typescript-eslint/require-await -- a bad pattern must reject, not throw
    async add(space, rule) {
      assertRulePattern(rule.pattern);
      const added: PermissionRule = {
        ...rule,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
      };
      bySpace.set(space.id, [...(bySpace.get(space.id) ?? []), added]);
      return added;
    },
    remove(space, id) {
      const rules = bySpace.get(space.id) ?? [];
      bySpace.set(
        space.id,
        rules.filter((r) => r.id !== id),
      );
      return Promise.resolve(rules.some((r) => r.id === id));
    },
  };
}

const fromRow = (r: PermissionRuleRow): PermissionRule => ({
  id: r.id,
  scope: r.scope as PermissionRule["scope"],
  agentId: r.agentId,
  workspaceId: r.workspaceId,
  toolName: r.toolName,
  pattern: r.pattern,
  createdBy: r.createdBy,
  createdAt: r.createdAt.toISOString(),
});

/**
 * Rules in the space's `permission_rules` table (the default). With `legacyFile`, the rules an
 * earlier version kept in a JSON file are imported the first time a space is read in this
 * process, and the file is then renamed `<file>.imported` so it is imported once. A rule whose
 * agent or workspace no longer exists is skipped.
 */
export function createDbRuleStore(
  o: { legacyFile?: (space: SpaceRef) => string; log?: { warn(o: object, m: string): void } } = {},
): PermissionRuleStore {
  const imported = new Map<string, Promise<void>>();
  const locks = new KeyedMutex();

  async function importFile(space: SpaceRef): Promise<void> {
    if (!o.legacyFile) return;
    const file = o.legacyFile(space);
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      // ignore: no file: nothing to import
      return;
    }
    for (const r of parseRules(text)) {
      const scope = r.scope;
      const agentId = scope === "agent" ? (r.agentId ?? null) : null;
      const workspaceId = scope === "workspace" ? (r.workspaceId ?? null) : null;
      if ((scope === "agent" && !agentId) || (scope === "workspace" && !workspaceId)) continue;
      const at = r.createdAt ? new Date(r.createdAt) : null;
      try {
        await addPermissionRule(space, {
          ...(UUID.test(r.id) ? { id: r.id } : {}),
          scope,
          agentId,
          workspaceId,
          toolName: r.toolName,
          pattern: r.pattern,
          createdBy: typeof r.createdBy === "string" ? r.createdBy : "",
          ...(at && !Number.isNaN(at.getTime()) ? { createdAt: at } : {}),
        });
      } catch (err) {
        o.log?.warn({ ruleId: r.id, err }, "an allow rule could not be imported");
      }
    }
    await rename(file, `${file}.imported`).catch((err: unknown) =>
      o.log?.warn({ err }, "the imported rules file was not renamed: it is read again next time"),
    );
  }

  const ready = (space: SpaceRef): Promise<void> => {
    let p = imported.get(space.id);
    if (!p) {
      p = locks.run(space.id, () => importFile(space));
      imported.set(space.id, p);
      // ignore: a failed import reaches the caller through `p`, and is tried again on the next read
      p.catch(() => imported.delete(space.id));
    }
    return p;
  };

  return {
    async list(space) {
      await ready(space);
      return (await listPermissionRules(space)).map(fromRow);
    },
    async add(space, rule) {
      assertRulePattern(rule.pattern);
      await ready(space);
      const { rule: row } = await addPermissionRule(space, {
        scope: rule.scope,
        agentId: rule.scope === "agent" ? rule.agentId : null,
        workspaceId: rule.scope === "workspace" ? rule.workspaceId : null,
        toolName: rule.toolName,
        pattern: rule.pattern,
        createdBy: rule.createdBy,
      });
      return fromRow(row);
    },
    async remove(space, id) {
      if (!UUID.test(id)) return false;
      await ready(space);
      return removePermissionRule(space, id);
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
