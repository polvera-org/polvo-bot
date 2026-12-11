import { createHash } from "node:crypto";
import { ts } from "../codec.js";
import type { Db } from "../db.js";
import { sql } from "../sql.js";
import type { PromptVersionSource } from "../types.js";
import { int, newId, now, table } from "./rows.js";
import { one } from "./util.js";

/**
 * The saved system prompts of an agent (`agents.instructions`), append-only: every change adds a
 * version, a rollback too, and nothing is rewritten. Versions are numbered 1, 2, 3 … per agent.
 * An agent that has none yet gets its current prompt as version 1 (`initial`) the first time the
 * prompt changes, so existing agents need no backfill and the prompt before a change is always
 * there to restore.
 */
export interface PromptVersion {
  id: string;
  agentId: string;
  version: number;
  instructions: string;
  contentHash: string;
  source: PromptVersionSource;
  proposalId: string | null;
  note: string | null;
  createdBy: string | null;
  createdAt: Date;
}

const T = table<PromptVersion>("agent_prompt_versions", {
  id: "id",
  agentId: "agent_id",
  version: ["version", int],
  instructions: "instructions",
  contentHash: "content_hash",
  source: "source",
  proposalId: "proposal_id",
  note: "note",
  createdBy: "created_by",
  createdAt: ["created_at", ts],
});

/** `sha256` hex of a prompt: what a version and a proposal's drift check compare. */
export const promptHash = (instructions: string): string =>
  createHash("sha256").update(instructions).digest("hex");

/** Newest first. `limit` unset: every version. */
export function listPromptVersions(db: Db, agentId: string, limit?: number) {
  return T.all(
    db,
    sql`SELECT * FROM ${T.ref} WHERE agent_id = ${agentId} ORDER BY version DESC ${
      limit === undefined ? sql`` : sql`LIMIT ${limit}`
    }`,
  );
}

/** One version of this agent; null when it does not exist or belongs to another agent. */
export const getPromptVersion = (db: Db, agentId: string, versionId: string) =>
  T.one(db, sql`SELECT * FROM ${T.ref} WHERE agent_id = ${agentId} AND id = ${versionId}`);

export interface PromptVersionInput {
  agentId: string;
  /** The prompt the agent has now, before this change. */
  previousInstructions: string;
  /** The prompt it is about to have. */
  nextInstructions: string;
  source: Exclude<PromptVersionSource, "initial">;
  proposalId?: string | null;
  note?: string | null;
  createdBy?: string | null;
}

/**
 * Adds the version `nextInstructions` and returns it. Snapshots `previousInstructions` first,
 * as `initial` (the agent has no version yet) or as an `owner` row noted "Saved outside the
 * history" (the latest version is not what the agent holds, so some path that keeps no history
 * changed it). Call it in the transaction that updates the agent: it locks the agent's row, so
 * two writers cannot take one number.
 */
export async function recordPromptVersion(db: Db, input: PromptVersionInput) {
  if (db.kind === "pg") await db.all(sql`SELECT id FROM agents WHERE id = ${input.agentId} FOR UPDATE`);
  const latest = await T.one(
    db,
    sql`SELECT * FROM ${T.ref} WHERE agent_id = ${input.agentId} ORDER BY version DESC LIMIT 1`,
  );
  const insert = async (version: number, v: Partial<PromptVersion>) =>
    one(
      await T.all(
        db,
        sql`INSERT INTO ${T.ref} ${T.values(
          { id: newId(), agentId: input.agentId, version, createdAt: now(), ...v },
          db.kind,
        )} RETURNING *`,
      ),
      "record prompt version",
    );
  const previousHash = promptHash(input.previousInstructions);
  let next = (latest?.version ?? 0) + 1;
  if (!latest || latest.contentHash !== previousHash) {
    await insert(next, {
      instructions: input.previousInstructions,
      contentHash: previousHash,
      source: latest ? "owner" : "initial",
      note: latest ? "Saved outside the history" : null,
    });
    next += 1;
  }
  return insert(next, {
    instructions: input.nextInstructions,
    contentHash: promptHash(input.nextInstructions),
    source: input.source,
    proposalId: input.proposalId ?? null,
    note: input.note ?? null,
    createdBy: input.createdBy ?? null,
  });
}
