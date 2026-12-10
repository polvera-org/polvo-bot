// A queue entry as the wire carries it: dates as ISO strings, the daily cap's time too (#451), and
// what the response schema accepts.
import { queueEntrySchema } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import type { QueueEntry } from "@polvo/engine";

import { queueEntryDto } from "../src/dto/review.js";

const entry: QueueEntry = {
  id: "github:00000000-0000-4000-8000-000000000001",
  kind: "github",
  sourceId: "00000000-0000-4000-8000-000000000001",
  title: "In the loop: Bump the engine",
  from: { kind: "automation", threadId: null, agentId: null, label: "acme/app" },
  asks: "Reviewed after midnight.",
  details: [],
  actions: ["open"],
  link: "/settings/github",
  blocking: false,
  problem: null,
  since: new Date("2026-11-10T09:00:00Z"),
  expiresAt: null,
  state: "in_progress",
};

describe("queueEntryDto", () => {
  it("carries when a review held back by the daily cap is tried again, as an ISO string", () => {
    const dto = queueEntryDto({ ...entry, dailyCap: { until: new Date("2026-11-11T03:00:00Z") } });
    expect(dto.dailyCap).toEqual({ until: "2026-11-11T03:00:00.000Z" });
    expect(queueEntrySchema.parse(dto).dailyCap).toEqual({ until: "2026-11-11T03:00:00.000Z" });
  });

  it("leaves it out when there is none", () => {
    const dto = queueEntryDto(entry);
    expect("dailyCap" in dto).toBe(false);
    expect(queueEntrySchema.parse(dto)).toMatchObject({ since: "2026-11-10T09:00:00.000Z", expiresAt: null });
  });
});
