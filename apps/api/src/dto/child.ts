// A lead chat's child as the wire carries it (orchestration design 11.8): the engine's view with
// its dates as ISO strings. The children routes and the review queue send it.
import type { ChildView } from "@polvo/engine";
import type { ChildDto } from "@polvo/shared";

/** The engine's view of a child, as the wire carries it. */
export function childDto(v: ChildView): ChildDto {
  return {
    ...v,
    reportedAt: v.reportedAt ? v.reportedAt.toISOString() : null,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}
