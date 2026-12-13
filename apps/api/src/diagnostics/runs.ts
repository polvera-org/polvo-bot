import {
  getAgent,
  getAgentBySlug,
  getRun,
  getThread,
  listDiagnosticMessages,
  listRunEgress,
  listRunEvents,
  listRuns,
} from "@polvo/db";
import type { Run } from "@polvo/db";
import type { Redactor, SpaceRef } from "@polvo/kernel";
import { isRecord } from "@polvo/base";
import { z } from "zod";

import { boundedPage, boundValue, clipText, DiagnosticMissing } from "./tools.js";

export const date = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
export const seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const short = z.string().min(1).max(200);
export const statuses = z
  .union([short, z.array(short).min(1).max(16)])
  .transform((v) => (typeof v === "string" ? [v] : v));

export const runFilters = z.strictObject({
  agentId: z.uuid().optional(),
  agentSlug: short.optional(),
  since: date.optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export const runsInput = runFilters.extend({
  threadId: z.uuid().optional(),
  sessionId: z.uuid().optional(),
  origin: z.enum(["owner", "channel", "automation", "delegation"]).optional(),
  status: statuses.optional(),
  endReason: short.optional(),
  cursor: z.strictObject({ at: date, id: z.uuid() }).optional(),
});

export async function agentIdOf(space: SpaceRef, o: { agentId?: string; agentSlug?: string }) {
  if (!o.agentSlug) return o.agentId;
  const agent = await getAgentBySlug(space, o.agentSlug);
  if (!agent || (o.agentId && o.agentId !== agent.id))
    throw new DiagnosticMissing("No matching agent in this space.");
  return agent.id;
}

export function runUsage(run: Run) {
  return {
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    costMicrousd: run.costMicrousd,
    toolCostMicrousd: run.toolCostMicrousd,
    delegatedCostMicrousd: run.delegatedCostMicrousd,
    costEstimated: run.costEstimated,
    apiEquivMicrousd: run.apiEquivMicrousd,
  };
}

async function runSummary(space: SpaceRef, run: Run, redactor: Redactor) {
  const [agent, thread] = await Promise.all([
    getAgent(space, run.agentId),
    run.threadId ? getThread(space, run.threadId) : null,
  ]);
  const clipped = (value: string | null | undefined, max: number) =>
    value == null ? null : clipText(redactor.redact(value), max);
  return {
    id: run.id,
    agentId: run.agentId,
    sessionId: run.sessionId,
    threadId: run.threadId,
    origin: run.origin,
    agentName: clipped(agent?.name, 512),
    agentSlug: clipped(agent?.slug, 512),
    threadTitle: clipped(thread?.title, 512),
    threadOrigin: thread?.origin ?? null,
    harness: clipped(run.harness, 512),
    model: clipped(run.model, 512),
    status: run.status,
    endReason: run.endReason,
    errorMessage: clipped(run.errorMessage, 1024),
    turns: run.turns,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    ...runUsage(run),
  };
}

export async function readRuns(
  space: SpaceRef,
  input: z.output<typeof runsInput>,
  redactor: Redactor,
) {
  const { threadId, sessionId, origin, status, endReason, since, cursor, limit } = input;
  const filters = { threadId, sessionId, origin, status, endReason, since, cursor };
  const agentId = await agentIdOf(space, input);
  const rows = await listRuns(space, {
    ...filters,
    ...(agentId ? { agentId } : {}),
    limit: limit + 1,
  });
  const items = boundedPage(
    await Promise.all(
      rows.slice(0, limit).map(async (row) => await runSummary(space, row, redactor)),
    ),
    limit,
    55 * 1024,
  );
  const last = rows[items.length - 1];
  return {
    items,
    nextCursor: last && items.length < rows.length ? { at: last.createdAt, id: last.id } : null,
  };
}

export const runInput = z
  .strictObject({
    runId: z.uuid().optional(),
    threadId: z.uuid().optional(),
    eventTypes: z.array(short).min(1).max(64).optional(),
    afterSeq: seq.default(0),
    eventLimit: z.number().int().min(1).max(500).default(150),
    coalesceText: z.boolean().default(true),
    includeMessages: z.boolean().default(true),
    messageLimit: z.number().int().min(1).max(100).default(50),
    beforeMessageSeq: seq.optional(),
    includeEgress: z.boolean().default(false),
  })
  .refine((o) => Boolean(o.runId || o.threadId), { message: "Pass a runId or threadId." });

function textDelta(data: unknown): { messageId: string; text: string } | null {
  if (!isRecord(data) || typeof data.messageId !== "string" || typeof data.text !== "string")
    return null;
  return { messageId: data.messageId, text: data.text };
}

function coalesce(rows: Awaited<ReturnType<typeof listRunEvents>>, enabled: boolean) {
  const entries: typeof rows = [];
  for (const row of rows) {
    const prev = entries.at(-1);
    const next = enabled && row.type === "text.delta" ? textDelta(row.data) : null;
    const last = prev?.type === "text.delta" ? textDelta(prev.data) : null;
    if (prev && last && next && last.messageId === next.messageId) {
      entries[entries.length - 1] = { ...row, data: { ...last, text: last.text + next.text } };
    } else {
      entries.push(row);
    }
  }
  return entries;
}

export async function readRun(space: SpaceRef, o: z.output<typeof runInput>, redactor: Redactor) {
  const run = o.runId
    ? await getRun(space, o.runId)
    : (await listRuns(space, { threadId: o.threadId!, limit: 1 }))[0];
  if (!run || (o.threadId && run.threadId !== o.threadId))
    throw new DiagnosticMissing("No matching run in this space.");
  const [rows, notices, messages, egress, summary] = await Promise.all([
    listRunEvents(space, run.id, {
      afterSeq: o.afterSeq,
      limit: o.eventLimit + 1,
      ...(o.eventTypes ? { types: o.eventTypes } : {}),
    }),
    listRunEvents(space, run.id, { types: ["notice"], noticeCode: "guard_refused", limit: 51 }),
    o.includeMessages
      ? listDiagnosticMessages(
          space,
          run.threadId ? { threadId: run.threadId } : { sessionId: run.sessionId },
          {
            ...(o.beforeMessageSeq !== undefined ? { beforeSeq: o.beforeMessageSeq } : {}),
            limit: o.messageLimit + 1,
          },
        )
      : [],
    o.includeEgress ? listRunEgress(space, run.id, 100) : undefined,
    runSummary(space, run, redactor),
  ]);
  const events = boundedPage(
    coalesce(rows.slice(0, o.eventLimit), o.coalesceText).map((row) => {
      const data = redactor.redactJson(row.data);
      const delta = row.type === "text.delta" ? textDelta(data) : null;
      return {
        seq: row.seq,
        at: row.createdAt,
        type: row.type,
        data: delta
          ? { messageId: clipText(delta.messageId, 512), text: clipText(delta.text, 2500) }
          : boundValue(data, 4096),
      };
    }),
    o.eventLimit,
    22 * 1024,
  );
  const displayedMessages = boundedPage(
    messages.map((m) => ({
      id: m.id,
      seq: m.seq,
      sessionId: m.sessionId,
      runId: m.runId,
      authorKind: m.authorKind,
      at: m.createdAt,
      text: clipText(redactor.redact(m.text), 12000),
    })),
    o.messageLimit,
    22 * 1024,
  );
  const lastEvent = events.at(-1)?.seq;
  const lastMessage = displayedMessages.at(-1)?.seq;
  const guardRefusals = boundedPage(
    notices
      .flatMap((row) => {
        if (!isRecord(row.data) || row.data.code !== "guard_refused") return [];
        const { rule, matchedText, message, toolName } = row.data;
        return [{ seq: row.seq, at: row.createdAt, rule, matchedText, message, toolName }];
      })
      .map((row) => redactor.redactJson(row)),
    50,
    4096,
  );
  return {
    ...summary,
    report: boundValue(redactor.redactJson(run.report), 4096),
    guardRefusals,
    guardRefusalsTruncated: guardRefusals.length < notices.length,
    events,
    nextAfterSeq: lastEvent !== undefined && lastEvent !== rows.at(-1)?.seq ? lastEvent : null,
    ...(o.includeMessages
      ? {
          messages: displayedMessages.reverse(),
          nextBeforeMessageSeq:
            displayedMessages.length < messages.length ? (lastMessage ?? null) : null,
        }
      : {}),
    ...(egress ? { egress: boundedPage(redactor.redactJson(egress), 100, 3072) } : {}),
  };
}
