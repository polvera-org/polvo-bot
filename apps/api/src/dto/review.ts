// The owner's review queue as the wire carries it (orchestration design 12.5): an item and one
// entry of the queue, with their dates as ISO strings.
import type { QueueEntry, ReviewView } from "@polvo/engine";
import type { QueueEntryDto, ReviewItemDto } from "@polvo/shared";

/** The engine's view of an item, as the wire carries it. */
export function reviewDto(v: ReviewView): ReviewItemDto {
  return {
    ...v,
    reasons: v.reasons as ReviewItemDto["reasons"],
    createdAt: v.createdAt.toISOString(),
    decidedAt: v.decidedAt ? v.decidedAt.toISOString() : null,
  };
}

/** One entry of the queue, as the wire carries it. */
export function queueEntryDto(e: QueueEntry): QueueEntryDto {
  const { dailyCap, ...rest } = e;
  return {
    ...rest,
    since: e.since.toISOString(),
    expiresAt: e.expiresAt ? e.expiresAt.toISOString() : null,
    ...(dailyCap ? { dailyCap: { until: dailyCap.until.toISOString() } } : {}),
  };
}
