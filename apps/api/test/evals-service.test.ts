// The core evals service (evals seam, #602) against a fake `EvalSubjectSource`: target
// resolution, idempotency, the re-confirm conflicts, static order (mirror, then remote) and the
// defect links. No plugin and no GitHub: the service only sees the source's contract.
import type { EvalSubject } from "@polvo/base";
import { listEvalDefectLinks } from "@polvo/db";
import type { EvalContent, EvalDefectLinkInput, EvalSubjectSource, SpaceRef } from "@polvo/kernel";
import { PR_QUALITY_RUBRIC } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createEvals, type FixtureJudge } from "../src/evals/service.js";
import type { ReadGit } from "../src/evals/static.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const base = "a".repeat(40);
const head = "b".repeat(40);
const other = "c".repeat(40);
const delta = { lang: "ts" as const, eslint: null, importGraph: null, largeFiles: [], largeFilesGrown: 0 };
const dimension = { level: 3, reason: "The fixture held.", evidence: ["A fixture assertion passed."] };
const scores = { dimensions: { correctness_scope: dimension, simplicity: dimension, tests: dimension } };

function subjectOf(number: number, over: Partial<EvalSubject> = {}): EvalSubject {
  return {
    source: "fake", ref: `acme/app#${number}`, version: head, kind: "code_change",
    at: new Date("2026-12-01T12:00:00Z"), baseVersion: base, meta: { headSha: other }, ...over,
  };
}

/** A source with a ready subject per number; `ready` answers null for the numbers it leaves out. */
function fakeSource(over: { ready?: (number: number) => EvalSubject | null; links?: EvalDefectLinkInput[] } = {}) {
  const ready = over.ready ?? ((number: number) => subjectOf(number));
  const files = [{ path: "a.ts", before: null, after: "a.ts" }];
  const source = {
    id: "fake",
    canonicalRef: vi.fn((ref: string) => (/^[\w-]+\/[\w-]+#[1-9]\d*$/.test(ref) ? ref.toLowerCase() : null)),
    confirm: vi.fn((_space: SpaceRef, ref: string) => Promise.resolve(ready(Number(ref.split("#")[1])))),
    content: vi.fn((): Promise<EvalContent> => Promise.resolve({
      status: "complete", sections: [{ label: "merged_diff", text: "diff", trusted: false }], redact: [],
    })),
    defectLinks: vi.fn((_space: SpaceRef, subject: EvalSubject, _blame?: unknown) => Promise.resolve(
      (over.links ?? []).map((link) => ({ ...link, subjectRef: subject.ref })),
    )),
    repository: vi.fn(() => "acme/app"),
    changedFiles: vi.fn(() => Promise.resolve(files)),
    fileText: vi.fn(() => Promise.resolve("export const a = 1;")),
  } satisfies EvalSubjectSource;
  return source;
}

/** A bare mirror that answers the few git reads the static measure makes. */
const mirrorRead: ReadGit = (args) => {
  switch (args[0]) {
    case "rev-list": return Promise.resolve(`${head} ${base}\n`);
    case "diff": return Promise.resolve("M\0a.ts\0");
    case "cat-file": return Promise.resolve("export const a = 1;\n");
    default: return Promise.reject(new Error(`unexpected git ${args.join(" ")}`));
  }
};

const link: EvalDefectLinkInput = {
  source: "fake", subjectRef: "ignored", defectKind: "fix", defectRef: "acme/app#99",
  defectUrl: "https://example.com/acme/app/pull/99", tier: 2, confidence: "medium", evidence: "2 of 2 lines traced.",
};

describe.skipIf(!reachable)("core evals service", () => {
  let w: World;
  let space: SpaceRef;
  let next = 100;
  const target = (ref: string, source = "fake", rubricId = PR_QUALITY_RUBRIC.id) => ({ rubricId, source, ref });
  /** A number no other test used, so rows never meet. */
  const fresh = () => next++;

  beforeAll(async () => {
    w = await startWorld();
    space = await w.spaceRef((await w.setup()).spaceId);
  });
  afterAll(async () => {
    await w?.close();
  });

  const evalsOf = (source: EvalSubjectSource, extra: Partial<Parameters<typeof createEvals>[0]> = {}) =>
    createEvals({ source: (id) => (id === source.id ? source : null), redactor: w.deps.redactor, ...extra });

  it("answers an unknown rubric and an unknown source with 404 and a bad reference with 400", async () => {
    const evals = evalsOf(fakeSource());
    for (const call of [
      () => evals.read(space, target("acme/app#1", "fake", "nope")),
      () => evals.score(space, target("acme/app#1", "other")),
      () => evals.upload(space, target("acme/app#1", "other"), { subjectVersion: head, baseVersion: base, staticDelta: delta }),
    ]) await expect(call()).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(evals.read(space, target("not a ref"))).rejects.toMatchObject({
      code: "validation_error", status: 400, message: "The source does not recognise this subject reference.",
    });
    await expect(evals.score(space, target("acme/app#0"))).rejects.toMatchObject({ code: "validation_error" });
  });

  it("gives null when the subject is not ready, and hides upstream text when the source throws", async () => {
    const number = fresh();
    expect(await evalsOf(fakeSource({ ready: () => null })).score(space, target(`acme/app#${number}`))).toBeNull();
    expect((await evalsOf(fakeSource()).read(space, target(`acme/app#${number}`))).result).toBeNull();
    const source = fakeSource();
    source.confirm.mockRejectedValueOnce(new Error("token ghp_secret leaked in upstream text"));
    const failure = await evalsOf(source).score(space, target(`acme/app#${number}`)).catch((err: unknown) => err);
    expect(failure).toMatchObject({ code: "upstream_error", message: "The source could not confirm this subject." });
    expect(JSON.stringify(failure)).not.toContain("ghp_secret");
  });

  it("scores once, then reads nothing but the confirmation until forced; automatic work is never forced", async () => {
    const number = fresh();
    const source = fakeSource();
    const evals = evalsOf(source);
    const ref = `Acme/App#${number}`;
    const first = await evals.score(space, target(ref));
    expect(first).toMatchObject({
      source: "fake", subjectRef: `acme/app#${number}`, subjectVersion: head, baseVersion: base,
      subjectMeta: { headSha: other }, rubricId: "pr-quality", rubricVersion: PR_QUALITY_RUBRIC.version,
      state: "skipped", costMicrousd: 0,
    });
    const reads = () => [source.content, source.defectLinks, source.changedFiles, source.fileText].map((fn) => fn.mock.calls.length);
    const afterFirst = reads();
    expect(afterFirst[1]).toBe(1);
    const second = await evals.score(space, target(ref));
    expect(second?.id).toBe(first?.id);
    expect(reads()).toEqual(afterFirst);
    expect(source.confirm).toHaveBeenCalledTimes(3);
    // An automatic run never forces: it stays idempotent even when asked to.
    expect((await evals.score(space, target(ref), { force: true, automatic: true }))?.id).toBe(first?.id);
    expect(reads()).toEqual(afterFirst);
    // A manual force scores again, over the same row.
    const forced = await evals.score(space, target(ref), { force: true });
    expect(forced?.id).toBe(first?.id);
    expect(source.defectLinks).toHaveBeenCalledTimes(2);
    expect((await evals.read(space, target(ref))).result?.id).toBe(first?.id);
  });

  it("scores again when the baseline, the meta or the version of the subject moved", async () => {
    const number = fresh();
    let subject = subjectOf(number);
    const source = fakeSource({ ready: () => subject });
    const evals = evalsOf(source);
    const first = await evals.score(space, target(`acme/app#${number}`));
    subject = subjectOf(number, { meta: { headSha: base } });
    const meta = await evals.score(space, target(`acme/app#${number}`));
    expect(meta).toMatchObject({ id: first?.id, subjectMeta: { headSha: base } });
    subject = subjectOf(number, { baseVersion: null });
    expect(await evals.score(space, target(`acme/app#${number}`))).toMatchObject({
      baseVersion: null, staticDelta: null, errorMessage: expect.stringMatching(/could not verify the baseline/),
    });
    subject = subjectOf(number, { version: other });
    const moved = await evals.score(space, target(`acme/app#${number}`));
    expect(moved?.id).not.toBe(first?.id);
    expect((await evals.read(space, target(`acme/app#${number}`))).result?.subjectVersion).toBe(other);
  });

  it("refuses to record a subject that changed while it was scored", async () => {
    const number = fresh();
    const source = fakeSource({ links: [link] });
    source.confirm
      .mockResolvedValueOnce(subjectOf(number))
      .mockResolvedValueOnce(subjectOf(number, { version: other }));
    const evals = evalsOf(source);
    await expect(evals.score(space, target(`acme/app#${number}`))).rejects.toMatchObject({
      code: "conflict", message: "The subject changed. Try again.",
    });
    expect((await evals.read(space, target(`acme/app#${number}`))).result).toBeNull();
    expect(await listEvalDefectLinks(space, { source: "fake", subjectRefs: [`acme/app#${number}`] })).toEqual([]);
    // The same, when only the date moved.
    source.confirm.mockResolvedValueOnce(subjectOf(number)).mockResolvedValueOnce(subjectOf(number, { at: new Date(0) }));
    await expect(evals.score(space, target(`acme/app#${number}`))).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses a record that moved to another version while it was scored", async () => {
    const number = fresh();
    const source = fakeSource();
    const ref = target(`acme/app#${number}`);
    // Another request records a newer version between the first read and the last.
    source.defectLinks.mockImplementationOnce(async () => {
      const newer = fakeSource({ ready: () => subjectOf(number, { version: other, at: new Date("2026-12-02T00:00:00Z") }) });
      await evalsOf(newer).score(space, ref);
      return [];
    });
    const evals = evalsOf(source);
    await expect(evals.score(space, ref)).rejects.toMatchObject({
      code: "conflict", message: "The recorded subject changed. Try again.",
    });
    expect((await evals.read(space, ref)).result?.subjectVersion).toBe(other);
  });

  it("takes an upload only for the confirmed version and baseline, and keeps it on a re-score", async () => {
    const number = fresh();
    const evals = evalsOf(fakeSource());
    const ref = target(`acme/app#${number}`);
    const body = { subjectVersion: head, baseVersion: base, staticDelta: delta };
    for (const wrong of [{ ...body, subjectVersion: other }, { ...body, baseVersion: other }])
      await expect(evals.upload(space, ref, wrong)).rejects.toMatchObject({ code: "conflict", status: 409 });
    const unverified = evalsOf(fakeSource({ ready: () => subjectOf(number, { baseVersion: null }) }));
    await expect(unverified.upload(space, ref, body)).rejects.toMatchObject({ code: "conflict" });
    await expect(evalsOf(fakeSource({ ready: () => null })).upload(space, ref, body)).rejects.toMatchObject({ code: "conflict" });
    expect(await evals.upload(space, ref, body)).toMatchObject({ state: "pending", staticDelta: delta, baseVersion: base });
    const scored = await evals.score(space, ref, { force: true });
    expect(scored).toMatchObject({ state: "skipped", staticDelta: delta });
    // The latest record is another version of the subject: nothing of this version to merge into.
    const later = target(`acme/app#${fresh()}`);
    await evalsOf(fakeSource({ ready: (n) => subjectOf(n, { version: other }) })).score(space, later);
    await expect(evals.upload(space, later, body)).rejects.toMatchObject({
      code: "conflict", message: "The recorded subject changed. Refresh it before uploading static results.",
    });
  });

  it("measures from the local mirror first, then the source, and only with a baseline", async () => {
    const mirror = vi.fn((_space: SpaceRef, _repository: string) => Promise.resolve<ReadGit | null>(mirrorRead));
    const source = fakeSource();
    const local = await evalsOf(source, { mirror }).score(space, target(`acme/app#${fresh()}`));
    expect(local?.staticDelta).toMatchObject({ lang: "ts", largeFiles: [] });
    expect(mirror).toHaveBeenCalledWith(space, "acme/app");
    expect(source.changedFiles).not.toHaveBeenCalled();

    const absent = vi.fn(() => Promise.resolve<ReadGit | null>(null));
    const remote = await evalsOf(source, { mirror: absent }).score(space, target(`acme/app#${fresh()}`));
    expect(remote?.staticDelta).toMatchObject({ lang: "ts" });
    expect(source.changedFiles).toHaveBeenCalledTimes(1);

    // A mirror that lacks the objects falls through to the source.
    const broken = vi.fn(() => Promise.resolve<ReadGit | null>(() => Promise.reject(new Error("bad object"))));
    await evalsOf(source, { mirror: broken }).score(space, target(`acme/app#${fresh()}`));
    expect(source.changedFiles).toHaveBeenCalledTimes(2);

    const bare = fakeSource({ ready: (n) => subjectOf(n, { baseVersion: null }) });
    const unmeasured = await evalsOf(bare, { mirror }).score(space, target(`acme/app#${fresh()}`));
    expect(unmeasured?.staticDelta).toBeNull();
    expect(bare.changedFiles).not.toHaveBeenCalled();
    expect(mirror).toHaveBeenCalledTimes(1);
  });

  it("records each defect link once, bound to the mirror's blame, however often it re-scores", async () => {
    const number = fresh();
    const source = fakeSource({ links: [link] });
    const mirror = vi.fn(() => Promise.resolve<ReadGit | null>(mirrorRead));
    const evals = evalsOf(source, { mirror });
    const ref = target(`acme/app#${number}`);
    await evals.score(space, ref);
    await evals.score(space, ref, { force: true });
    const stored = await listEvalDefectLinks(space, { source: "fake", subjectRefs: [`acme/app#${number}`] });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ defectKind: "fix", defectRef: "acme/app#99", tier: 2, subjectRef: `acme/app#${number}` });
    expect((await evals.read(space, ref)).defectLinks).toHaveLength(1);
    // The blame handed to the source reads the mirror for this subject.
    const blame = source.defectLinks.mock.calls[0]![2] as ((files?: number) => Promise<unknown>) | undefined;
    expect(blame).toBeTypeOf("function");
    mirror.mockClear();
    expect(await blame!(1)).toEqual([]);
    expect(mirror).toHaveBeenCalledWith(space, "acme/app");
    // No mirror, no blame.
    const none = fakeSource();
    await evalsOf(none).score(space, target(`acme/app#${fresh()}`));
    expect(none.defectLinks.mock.calls[0]![2]).toBeUndefined();
  });

  it("judges manual work over the source's content, never automatic work, and keeps a failure generic", async () => {
    const number = fresh();
    const checkBudget = vi.fn(() => Promise.resolve(true));
    const score = vi.fn((): ReturnType<FixtureJudge["score"]> => Promise.resolve({
      state: "scored", skipReason: null, costMicrousd: 5, contentTruncated: false, rubricScores: scores,
    }));
    const source = fakeSource();
    const evals = evalsOf(source, { judge: { checkBudget, score } });
    const ref = target(`acme/app#${number}`);
    await evals.score(space, ref, { automatic: true });
    expect(checkBudget).not.toHaveBeenCalled();
    expect(source.content).not.toHaveBeenCalled();
    const row = await evals.score(space, ref, { force: true });
    expect(row).toMatchObject({ state: "scored", costMicrousd: 5, rubricScores: scores });
    expect(row?.scoredAt).toBeInstanceOf(Date);
    expect(score).toHaveBeenCalledWith(space, expect.objectContaining({ ref: `acme/app#${number}` }),
      expect.objectContaining({ sections: [expect.objectContaining({ label: "merged_diff" })], redact: [] }), expect.any(Number));

    const secret = "synthetic-secret";
    score.mockRejectedValueOnce(new Error(secret));
    const failed = await evals.score(space, ref, { force: true });
    expect(failed).toMatchObject({ state: "failed", errorMessage: "Rubric scoring failed." });
    expect(JSON.stringify(failed)).not.toContain(secret);
    // A score that names a dimension the rubric lacks is a failure, not a record.
    score.mockResolvedValueOnce({ state: "scored", skipReason: null, costMicrousd: 0, contentTruncated: false, rubricScores: { dimensions: { extra: dimension } } });
    expect(await evals.score(space, ref, { force: true })).toMatchObject({ state: "failed", rubricScores: null });
  });

  it("stores why the judge did not run: budget, an incomplete subject and empty content", async () => {
    const checkBudget = vi.fn(() => Promise.resolve(false));
    const score = vi.fn();
    const source = fakeSource();
    const evals = evalsOf(source, { judge: { checkBudget, score } });
    const ref = target(`acme/app#${fresh()}`);
    expect(await evals.score(space, ref)).toMatchObject({ state: "skipped", skipReason: "budget", errorMessage: null });
    expect(source.content).not.toHaveBeenCalled();
    checkBudget.mockResolvedValue(true);
    source.content.mockResolvedValueOnce({ status: "incomplete", message: "The source did not provide a complete diff." });
    expect(await evals.score(space, ref, { force: true })).toMatchObject({
      skipReason: null, contentTruncated: true, errorMessage: "The source did not provide a complete diff.",
    });
    source.content.mockResolvedValueOnce({ status: "empty" });
    expect(await evals.score(space, ref, { force: true })).toMatchObject({
      skipReason: "empty_content", contentTruncated: false, errorMessage: null,
    });
    expect(score).not.toHaveBeenCalled();
  });

  it("stops without recording when automatic work is cancelled", async () => {
    const number = fresh();
    const closing = new AbortController();
    const source = fakeSource({ links: [link] });
    source.defectLinks.mockImplementationOnce(() => {
      closing.abort();
      return Promise.resolve([{ ...link, subjectRef: `acme/app#${number}` }]);
    });
    const evals = evalsOf(source);
    expect(await evals.score(space, target(`acme/app#${number}`), { automatic: true, signal: closing.signal })).toBeNull();
    expect((await evals.read(space, target(`acme/app#${number}`))).result).toBeNull();
    expect(await listEvalDefectLinks(space, { source: "fake", subjectRefs: [`acme/app#${number}`] })).toEqual([]);
  });

  it("serializes same-subject requests under one lock key", async () => {
    const number = fresh();
    const source = fakeSource();
    const evals = evalsOf(source);
    const [a, b] = await Promise.all([
      evals.score(space, target(`acme/app#${number}`)),
      evals.score(space, target(`ACME/App#${number}`)),
    ]);
    expect(b?.id).toBe(a?.id);
    expect(source.defectLinks).toHaveBeenCalledTimes(1);
  });
});
