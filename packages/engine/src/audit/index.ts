// The audit log (SAFE-11). Rows are append-only in the database (a trigger refuses UPDATE and
// DELETE); here every detail is redacted before it is written.
import type { AuditLog, Author, Logger, SpaceRef } from "@polvo/kernel";
import { writeAudit } from "@polvo/db";
import type { ActorKind } from "@polvo/db";

import { inSpace } from "../core/context.js";
import type { SecretRedactor } from "../redact/index.js";

export interface AuditRow {
  actor: { kind: ActorKind; ref?: string | null };
  action: string;
  target?: string | null;
  detail?: Record<string, unknown>;
}

export interface EngineAudit extends AuditLog {
  /** With the database's actor kinds, which add `agent` to the kernel's `Author`. Throws when the write fails. */
  writeAs(space: SpaceRef, row: AuditRow): Promise<void>;
  /** The same, for call sites where a failed audit write must not fail the action: it is logged. */
  record(space: SpaceRef, row: AuditRow): Promise<void>;
}

export function actorOf(author: Author): AuditRow["actor"] {
  switch (author.kind) {
    case "owner":
      return { kind: "owner", ref: author.userId };
    case "automation":
      return { kind: "automation", ref: author.automationId };
    case "channel":
      return { kind: "channel", ref: author.channelId };
    case "system":
      return { kind: "system" };
    case "agent":
      return { kind: "agent", ref: author.agentId };
  }
}

export function createAudit(deps: { redactor: SecretRedactor; log: Logger }): EngineAudit {
  const writeAs = async (space: SpaceRef, row: AuditRow): Promise<void> => {
    const detail = row.detail ? deps.redactor.redactJson(row.detail) : undefined;
    await inSpace(space, (db) =>
      writeAudit(db, {
        actor: row.actor,
        action: row.action,
        target: row.target ?? null,
        ...(detail ? { detail } : {}),
      }),
    );
  };
  return {
    write: (space, row) =>
      writeAs(space, {
        actor: actorOf(row.actor),
        action: row.action,
        ...(row.target !== undefined ? { target: row.target } : {}),
        ...(row.detail ? { detail: row.detail } : {}),
      }),
    writeAs,
    async record(space, row) {
      try {
        await writeAs(space, row);
      } catch (err) {
        deps.log.error(
          { action: row.action, err: deps.redactor.redactError(err) },
          "audit write failed",
        );
      }
    },
  };
}
