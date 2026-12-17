// The Review page's decision log (#754): one row per decision, kept for good. A decision taken on
// the page is written once whatever the retries (its id is the client's); a browser's old local
// log is imported once whatever the devices or tabs (its key is when, what kind and how long).
import * as shared from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  REVIEW_DECISION_ACTIONS,
  REVIEW_DECISION_KINDS,
  REVIEW_DECISION_SOURCES,
  listReviewDecisions,
  recordReviewDecisions,
} from "../src/index.js";
import type { ReviewDecisionInput, SpaceRef } from "../src/index.js";
import { json, ts } from "../src/codec.js";
import { sql } from "../src/sql.js";
import type { TenantContext, TestSpaces } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe("review decision sets match @polvo/shared", () => {
  it("has the same values in both packages", () => {
    expect([...REVIEW_DECISION_KINDS]).toEqual([...shared.QUEUE_KINDS]);
    expect([...REVIEW_DECISION_ACTIONS]).toEqual([...shared.REVIEW_DECISION_ACTIONS]);
    expect([...REVIEW_DECISION_SOURCES]).toEqual([...shared.REVIEW_DECISION_SOURCES]);
  });
});

describe.skipIf(!reachable)("review decisions", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let space: SpaceRef;
  const owner = "user_owner";

  beforeAll(async () => {
    t = await openTestDb({ max: 4 });
    S = (await t.space("decide")).ctx;
    space = { id: S.spaceId, schemaName: S.schemaName };
  });
  afterAll(async () => {
    await t.cleanup();
  });

  const snapshot = { id: "approval:x", kind: "approval", title: "Run tests?", asks: "Runs them." };
  const taken = (over: Partial<Extract<ReviewDecisionInput, { source: "review" }>> = {}): ReviewDecisionInput => ({
    source: "review",
    id: crypto.randomUUID(),
    decidedAt: new Date("2026-12-10T10:00:00.123Z"),
    entryKind: "approval",
    entryId: "approval:11111111-1111-4111-8111-111111111111",
    action: "approve",
    waitedMs: 65_000,
    entrySnapshot: snapshot,
    decidedBy: owner,
    ...over,
  });
  const imported = (at: string, waitedMs = 1000): ReviewDecisionInput => ({
    source: "import",
    decidedAt: new Date(at),
    entryKind: "merge",
    waitedMs,
    decidedBy: owner,
  });

  interface Row {
    id: string;
    entry_kind: string;
    entry_id: string | null;
    action: string | null;
    waited_ms: number | string;
    entry_snapshot: unknown;
    note: string | null;
    choice: string | null;
    source: string;
    decided_by: string;
  }
  /** Every row, snapshot included, oldest first. */
  const rows = () =>
    withSpaceDb(S, async (db) =>
      (await db.all<Row>(sql`SELECT * FROM review_decisions ORDER BY decided_at, id`)).map((r) => ({
        ...r,
        entry_snapshot: r.entry_snapshot == null ? null : json().dec(r.entry_snapshot, db.kind),
      })),
    );

  it("keeps a decision with its action and the entry as the owner saw it", async () => {
    const input = taken();
    expect(await recordReviewDecisions(space, [input])).toEqual({ created: 1, kept: 0 });
    const row = (await rows()).find((r) => r.id === (input as { id: string }).id)!;
    expect(row).toMatchObject({
      entry_kind: "approval",
      entry_id: "approval:11111111-1111-4111-8111-111111111111",
      action: "approve",
      source: "review",
      decided_by: owner,
      entry_snapshot: snapshot,
      note: null,
      choice: null,
    });
    expect(Number(row.waited_ms)).toBe(65_000);
    const listed = await listReviewDecisions(space, { since: new Date("2026-12-01T00:00:00Z") });
    const one = listed.find((d) => d.id === (input as { id: string }).id)!;
    expect(one).toMatchObject({ entryKind: "approval", action: "approve", waitedMs: 65_000, source: "review" });
    expect(one.decidedAt.toISOString()).toBe("2026-12-10T10:00:00.123Z");
    // The list is light: the snapshot stays in the table.
    expect(one).not.toHaveProperty("entrySnapshot");
  });

  it("a decision sent twice (a retry) is kept once", async () => {
    const input = taken();
    expect(await recordReviewDecisions(space, [input])).toEqual({ created: 1, kept: 0 });
    expect(await recordReviewDecisions(space, [input])).toEqual({ created: 0, kept: 1 });
    expect((await rows()).filter((r) => r.id === (input as { id: string }).id)).toHaveLength(1);
  });

  it("an import is idempotent: the same local log from two devices or tabs lands once", async () => {
    const log = [imported("2026-11-01T08:00:00.001Z"), imported("2026-11-02T08:00:00.002Z", 5)];
    expect(await recordReviewDecisions(space, log)).toEqual({ created: 2, kept: 0 });
    // Another tab, the same log plus one more.
    const again = [...log, imported("2026-11-03T08:00:00.003Z")];
    expect(await recordReviewDecisions(space, again)).toEqual({ created: 1, kept: 2 });
    const mine = (await rows()).filter((r) => r.source === "import");
    expect(mine).toHaveLength(3);
    expect(mine.every((r) => r.entry_id === null && r.action === null && r.entry_snapshot === null)).toBe(true);
  });

  it("two decisions at the same moment but of another kind or wait are both imported", async () => {
    const at = "2026-10-01T08:00:00.000Z";
    const r = await recordReviewDecisions(space, [
      imported(at, 1),
      imported(at, 2),
      { ...imported(at, 1), entryKind: "github" },
    ]);
    expect(r).toEqual({ created: 3, kept: 0 });
  });

  it("a decision taken on the page never counts as an import duplicate", async () => {
    const at = "2026-09-01T08:00:00.000Z";
    await recordReviewDecisions(space, [imported(at, 7)]);
    const r = await recordReviewDecisions(space, [
      taken({ decidedAt: new Date(at), entryKind: "merge", waitedMs: 7 }),
    ]);
    expect(r).toEqual({ created: 1, kept: 0 });
  });

  it("lists the window only, oldest first, and never removes what is older", async () => {
    const old = taken({ decidedAt: new Date("2025-01-01T00:00:00Z") });
    await recordReviewDecisions(space, [old]);
    const since = new Date("2026-11-01T00:00:00Z");
    const listed = await listReviewDecisions(space, { since });
    expect(listed.every((d) => d.decidedAt >= since)).toBe(true);
    const times = listed.map((d) => d.decidedAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect((await rows()).some((r) => r.id === (old as { id: string }).id)).toBe(true);
  });

  it("a limit keeps the newest of the window", async () => {
    const since = new Date("2026-11-01T00:00:00Z");
    const all = await listReviewDecisions(space, { since });
    const two = await listReviewDecisions(space, { since, limit: 2 });
    expect(two.map((d) => d.id)).toEqual(all.slice(-2).map((d) => d.id));
  });

  it("a batch is all or none", async () => {
    const before = (await rows()).length;
    const bad = { ...taken(), action: "nope" } as unknown as ReviewDecisionInput;
    await expect(recordReviewDecisions(space, [taken(), bad])).rejects.toThrow();
    expect((await rows()).length).toBe(before);
  });

  it("keeps the owner's note with the decision, and the read stays light without it", async () => {
    const note = "Split the migration in two.\nThen run the suite again.";
    const input = taken({ action: "send_back", entryKind: "merge", note });
    await recordReviewDecisions(space, [input]);
    const id = (input as { id: string }).id;
    expect((await rows()).find((r) => r.id === id)!.note).toBe(note);
    const listed = await listReviewDecisions(space, { since: new Date("2026-12-01T00:00:00Z") });
    expect(listed.find((d) => d.id === id)).not.toHaveProperty("note");
  });

  it("the table refuses a note on an imported decision", async () => {
    await expect(
      withSpaceDb(S, (db) =>
        db.run(sql`INSERT INTO review_decisions (id, decided_at, entry_kind, waited_ms, source, decided_by, note)
          VALUES (${crypto.randomUUID()}, ${ts.enc(new Date("2026-08-01T00:00:00Z"), db.kind)},
            'merge', 1, 'import', ${owner}, 'not mine')`),
      ),
    ).rejects.toThrow(/review_decisions_shape_check|CHECK constraint/);
  });

  it("keeps the option picked in an answer, and the read leaves it out", async () => {
    const input = taken({ action: "answer", entryKind: "github", choice: "Per account", note: "Sync later." });
    await recordReviewDecisions(space, [input]);
    const id = (input as { id: string }).id;
    expect((await rows()).find((r) => r.id === id)).toMatchObject({ choice: "Per account", note: "Sync later." });
    const listed = await listReviewDecisions(space, { since: new Date("2026-12-01T00:00:00Z") });
    expect(listed.find((d) => d.id === id)).not.toHaveProperty("choice");
  });

  it("the table refuses a choice on an imported decision, or on any action but answer", async () => {
    const insert = (source: string, action: string | null, snap: string | null) =>
      withSpaceDb(S, (db) =>
        db.run(sql`INSERT INTO review_decisions
            (id, decided_at, entry_kind, entry_id, action, waited_ms, entry_snapshot, source, decided_by, choice)
          VALUES (${crypto.randomUUID()}, ${ts.enc(new Date("2026-08-02T00:00:00Z"), db.kind)}, 'github',
            ${action === null ? null : "github:x"}, ${action}, 1, ${snap}, ${source}, ${owner}, 'Per account')`),
      );
    const check = /review_decisions_(shape|choice)_check|CHECK constraint/;
    await expect(insert("import", null, null)).rejects.toThrow(check);
    await expect(insert("review", "approve", "{}")).rejects.toThrow(check);
    await expect(insert("review", "answer", "{}")).resolves.not.toThrow();
  });
});
