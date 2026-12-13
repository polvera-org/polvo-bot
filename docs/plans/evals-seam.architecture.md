# Evals seam (#602) — Architecture

- **Context Scope:** polvo-bot `v0.5.2` (read at `b230346f8`; `origin/v0.5.2` at `604245d4d` differs only in install/isolation files). Issue #602, steps 0–6.
- **Decision:** Core owns a source-agnostic evals contract: pure types in `@polvo/base`, a source interface plus a scorecard evidence interface as a kernel point (`@polvo/kernel`), zod record schemas and the rubric registry in `@polvo/shared`, and two generic tables in `@polvo/db`. The GitHub plugin implements both interfaces and provides them per source id through `serviceKey`. The API service holds only lock, idempotency, budget and upsert. Every step is additive until step 4, which switches consumers and deletes the PR-shaped code, so the feature branch stays green after each merge.

## 1. Shapes Considered & Trade-Offs

- **Shape A (chosen): kernel point + plugin-provided source.** Same pattern as `packages/kernel/src/points/voice.ts` (`VoiceKeys`): the contract lives in the kernel, the plugin calls `host.services.provide(...)` in `load`, and the host reads it with `services.maybe`. Core never names GitHub. A second source later is one more `provide` under another id. Cost: a few optional methods for code subjects (`repository`, `changedFiles`, `fileText`) because static analysis and blame stay in core, where the local git mirror is.
- **Shape B (rejected): adapter in the composition root.** `compose.ts` wraps `GitHubWorkService` into a generic object and passes it to the service. It needs fewer files, but it moves provenance and defect matching into `compose.ts` (still core), leaves `provenance.ts`/`escaped-defects.ts` GitHub logic in `apps/api`, and the guard could not tell glue from core. That is the hot-glue #602 asks to avoid.
- **Shape C (rejected): a generic registry service (`EvalSources.register`).** A host-owned registry that plugins call. It adds a mutable registry and a load-order dependency. `serviceKey` is already keyed by id (`packages/kernel/src/runtime/services.ts`, `impls: Map<string, unknown>`), so `evalSourceKey(id)` gives the same lookup without new machinery.

## 2. Frozen Contracts & Boundaries

### 2.1 Pure types: `packages/base/src/evals.ts` (new; export from `packages/base/src/index.ts`)

They live in base because router (judge), kernel (source), shared (schemas) and db all need them, and base is their only common dependency.

```ts
export type EvalMetaValue = string | number | boolean | null;
export type EvalSubjectMeta = Readonly<Record<string, EvalMetaValue>>;

/** What identifies one evaluated thing. `ref` is canonical (the source's `canonicalRef`). */
export interface EvalSubjectKey { source: string; ref: string; version: string }

/** A confirmed, ready subject. `baseVersion`: the version it is compared against; null when unverified. */
export interface EvalSubject extends EvalSubjectKey {
  kind: string;            // e.g. "code_change"; must equal the rubric's subjectKind
  at: Date;                // when this version came to be (a PR: merged_at)
  baseVersion: string | null;
  meta: EvalSubjectMeta;   // source-only facts (GitHub: { headSha })
}

export interface EvalDiffStat { path: string; additions: number; deletions: number; binary?: boolean }
/** One labelled block of judge input. `trusted: false` text is scrubbed and tag-escaped by the judge. */
export interface EvalSection { label: string; text: string; trusted: boolean; diffStats?: EvalDiffStat[] }
export interface EvalSectionSpec { label: string; format: "text" | "diff" }

export interface EvalRubricLevel { level: number; label: string; anchor: string; example: string }
export interface EvalRubricDimension { id: string; title: string; question: string; levels: EvalRubricLevel[] }
/** The hashed part: exactly the rubric JSON file. */
export interface EvalRubricAnchors { version: string; scale: { min: number; max: number }; dimensions: EvalRubricDimension[] }
export interface EvalRubric {
  id: string;                          // "pr-quality"; the API's :rubric
  version: string;                     // === anchors.version
  subjectKind: string;                 // "code_change"
  instructions: readonly string[];     // system lines before the sections
  sections: readonly EvalSectionSpec[];// every one required, rendered in this order
  anchors: EvalRubricAnchors;
}
/** Judge-owned label; a rubric may not use it. */
export const EVAL_TRUNCATION_LABEL = "truncation";
```

**Hash invariant:** `rubricSha256 = sha256Hex(canonicalRubricJson(rubric.anchors))`. For `pr-quality` it stays `2038627047869afd21a878adc7ce0c7985454a21fd2bd18dea70cee787698c7c`, the value pinned in the owner's signed-off calibration labels. `packages/shared/src/rubrics/pr-quality-v1.json` stays byte-identical. A change to `instructions` or `sections` of a rubric requires a new rubric `version`, because the hash does not cover them.

### 2.2 Kernel point: `packages/kernel/src/points/evals.ts` (new; `export *` from `packages/kernel/src/index.ts`)

```ts
import type { EvalSection, EvalSubject } from "@polvo/base";

export interface EvalChangedFile { path: string; before: string | null; after: string | null }
export type EvalContent =
  | { status: "complete"; sections: EvalSection[]; redact: string[] }  // redact: identity strings to erase
  | { status: "incomplete"; message: string }                           // stored as errorMessage, contentTruncated = true
  | { status: "empty" };                                                // skipReason "empty_content"
export interface EvalDefectLinkInput {
  source: string; subjectRef: string;              // the subject that introduced the defect
  defectKind: "revert" | "fix" | "issue";
  defectRef: string; defectUrl: string;
  tier: 1 | 2; confidence: "high" | "medium"; evidence: string;
}
/** Blamed commit per removed line, or null when it could not be read. Bound to one subject by core. */
export type EvalBlame = (expectedFiles?: number) => Promise<(string | null)[] | null>;

export interface EvalSubjectSource {
  readonly id: string;                                              // "github"
  /** Validates and normalises a ref ("Acme/App#12" -> "acme/app#12"); null when not this source's. */
  canonicalRef(ref: string): string | null;
  /** The ready subject, or null when it is not ready (a PR: not merged). Throws on upstream failure. */
  confirm(space: SpaceRef, ref: string): Promise<EvalSubject | null>;
  content(space: SpaceRef, subject: EvalSubject): Promise<EvalContent>;
  /** Defect links that `subject` (a fix) attributes to earlier subjects of this source. */
  defectLinks(space: SpaceRef, subject: EvalSubject, blame?: EvalBlame): Promise<EvalDefectLinkInput[]>;
  // Code subjects only. Absent: no static analysis and no blame for this source.
  /** The remote a ready local mirror of this subject's repository resolves to (GitHub: "owner/name"). */
  repository?(subject: EvalSubject): string | null;
  /** Files changed between subject.baseVersion and subject.version; null when incomplete. */
  changedFiles?(space: SpaceRef, subject: EvalSubject): Promise<EvalChangedFile[] | null>;
  fileText?(space: SpaceRef, subject: EvalSubject, version: string, path: string): Promise<string | null>;
}
export const evalSourceKey = (id: string) => serviceKey<EvalSubjectSource>(`eval-source:${id}`);

declare module "../kernel.js" {   // same declaration-merging pattern as plugin-github work.ts
  interface KernelEvents {
    /** A subject may be ready for evaluation. Core confirms before it scores. */
    "evals.subject.ready": { spaceId: string; source: string; ref: string; kind: string };
  }
}

// Scorecard evidence (types moved from packages/plugins/github/src/scorecard.ts + scorecard-api.ts, unchanged shape)
export interface ScorecardCandidate { repo: string; number: number; headRepo: string; headRef: string }
export type ScorecardSize = "S" | "M" | "L";
export type ScorecardBound = "budget" | "cancelled" | "deadline" | "truncated";
export type ScorecardIncomplete = { status: "incomplete"; reason: ScorecardBound };
export type ScorecardFact<T> = { status: "verified"; value: T } | { status: "unknown" } | ScorecardIncomplete;
export interface ScorecardReadOptions { deadlineAt: number; signal?: AbortSignal; maxReads: number; projectId?: string | null }
export type ScorecardPullEvidence =
  | { status: "unavailable" } | { status: "not_merged" } | ScorecardIncomplete
  | (ScorecardCandidate & {
      status: "merged";
      subject: { source: string; ref: string };   // NEW: the eval subject key, so core never builds a ref
      headSha: string; mergeSha: string; createdAt: string; mergedAt: string;
      firstCommit: ScorecardFact<{ sha: string; at: string }>;
      size: ScorecardFact<ScorecardSize>;
    });
export interface ScorecardEvidence { reads: number; results: ScorecardPullEvidence[] }
export interface ScorecardEvidenceService {
  read(space: SpaceRef, candidates: readonly ScorecardCandidate[], options: ScorecardReadOptions): Promise<ScorecardEvidence>;
}
export const ScorecardEvidenceSource = serviceKey<ScorecardEvidenceService>("scorecard-evidence");
```

### 2.3 Shared schemas and rubric registry

`packages/shared/src/evals.ts` (new; exported from `packages/shared/src/index.ts`):

- `canonicalRubricJson` (moved unchanged from `quality.ts`).
- `rubricDimensionScoreSchema = z.strictObject({ evidence: string[1..6] (each trim 1..240), level: z.number().int(), reason: line })`, and `rubricDimensionScoreSchemaFor(rubric)` with `level` bounded by `rubric.anchors.scale.min..max`.
- `rubricScoresSchema = z.strictObject({ dimensions: z.record(z.string(), rubricDimensionScoreSchema.nullable()), tokens: tokens.optional() })` for stored records. `rubricScoresSchemaFor(rubric)` is a strict object with exactly the rubric's dimension ids. **Stored shape changes** from flat `{ correctness_scope, simplicity, tests, tokens }` to `{ dimensions: {…}, tokens }`; no installs hold rows.
- `staticDeltaSchema` / `StaticDelta` (renamed from `prStaticDeltaSchema`, same body).
- `evalStaticUploadSchema = z.strictObject({ subjectVersion: z.string().min(1).max(200), baseVersion: z.string().min(1).max(200), staticDelta: staticDeltaSchema })`.
- `evalSkipReason = z.enum(["no_openrouter_key", "budget", "cost_cap", "empty_content"])`.
- `evalResultRecordSchema` (`EvalResultRecord`): `id, source, subjectRef, subjectVersion, baseVersion (nullable), subjectAt, subjectMeta (record of EvalMetaValue), rubricId, rubricVersion, rubricSha256 (64 hex), state (pending|scored|partial|failed|skipped), skipReason (nullable), errorMessage (nullable), judgeModel, judgeProvider, contentTruncated, staticDelta (nullable), rubricScores (nullable), costMicrousd, scoredAt (nullable), createdAt, updatedAt`.
- `evalDefectLinkSchema` (`EvalDefectLink`): `id, source, subjectRef, defectKind (revert|fix|issue), defectRef, defectUrl (url), tier (1|2), confidence (high|medium), evidence (line), detectedAt`.
- `EVAL_RUBRICS: readonly EvalRubric[]`, `evalRubric(id): EvalRubric | null`, `evalRubricsFor(kind): EvalRubric[]`.

`packages/shared/src/rubrics/pr-quality.ts` (new): `PR_QUALITY_RUBRIC: EvalRubric` = `{ id: "pr-quality", version: anchors.version, subjectKind: "code_change", instructions: [the two current system lines of quality-judge.ts promptOf, verbatim], sections: [{pr_summary,text},{linked_issues,text},{pr_description,text},{merged_diff,diff}], anchors: pr-quality-v1.json }`. Keep the `PR_QUALITY_RUBRIC_V1` export (the anchors JSON): `apps/web/src/routes/agents/ScorecardSection.tsx` reads `.version`.

`packages/shared/src/quality.ts` is deleted in step 4, not before.

### 2.4 PR sections builder: `packages/plugins/github/src/eval-sections.ts` (new; exported from the plugin `index.ts`)

It is the only producer of PR judge input. Both the plugin's `content()` and `scripts/pr-quality-judge.mjs` use it, so calibration (v0.5.3) measures exactly the production prompt.

```ts
export interface PrSectionsInput {
  repo: string; number: number; changedFiles: number; additions: number; deletions: number;
  title: string; body: string;
  diff: string;                                   // unified git diff with `diff --git` headers
  diffStats?: EvalDiffStat[];
  issues?: { title: string; body: string; insider: boolean }[];
  identities?: (string | number | null | undefined)[]; // author login/id/name/email, head branch, committer names/emails
}
export function prEvalSections(input: PrSectionsInput): { sections: EvalSection[]; redact: string[] };
```
- `pr_summary` (trusted): `JSON.stringify({ repo, pr_number, changed_files, additions, deletions })`.
- `linked_issues` (untrusted): JSON of insider issues, first 2, `title.slice(0,300)`, `body.slice(0,8000)` (plain slice, as router `clip`).
- `pr_description` (untrusted): JSON `{ title: slice 300, body: slice 4000 }`.
- `merged_diff` (untrusted): `diff` as is, plus `diffStats`.
- `redact`: `identities` stringified, trimmed, dropped when empty.

### 2.5 Judge: `packages/router/src/quality-judge.ts` (rewritten in place; names kept)

```ts
export interface QualityJudgeInput {
  rubric: EvalRubric;
  subject: { key: EvalSubjectKey; kind: string; sections: EvalSection[]; redact?: string[] };
}
// QualityJudgeOptions: drop `rubric`; keep apiKey, baseUrl, fetch, model, provider, temperature,
// maxPrMicrousd, estimateCallMicrousd, swapOrder, canonicalRubricJson, parseScore.
export interface QualityJudgeResult {
  state: "scored" | "partial" | "failed" | "skipped";
  skipReason: "no_openrouter_key" | "cost_cap" | "empty_content" | null;
  scores: { dimensions: Record<string, Score | null>; tokens?: Tokens };
  errors: Record<string, string>;
  costMicrousd: number; model: string; provider: string;
  rubricVersion: string; rubricSha256: string; contentTruncated: boolean;
}
```
Rules:
1. It throws when `subject.kind !== rubric.subjectKind`, or when the section labels are not exactly the rubric's labels, each once. It also throws when a rubric uses `EVAL_TRUNCATION_LABEL`.
2. The system prompt is `rubric.instructions` lines, then one block per rubric section in rubric order: `<label>text</label>` for `text`, and `<label>\ntext\n</label>` for `diff`. Then `<truncation>{"omitted_files":[…],"diff_truncated":bool,"truncated_files":[…]}</truncation>`, only when something was omitted or cut. `omitted_files`/`diff_truncated` leave `pr_summary`: that is the one intended prompt change.
3. Untrusted sections get today's `scrubber`. The identity list is `subject.redact`. Tag escaping covers every rubric label plus `truncation`. Trusted sections are inserted as is.
4. Diff handling is today's `diffParts`/`DIFF_LIMIT` logic (lockfile/binary omission, tests last on overflow, truncation markers), applied across all `diff`-format sections, and `diffStats` comes from the section. `empty` means every diff section is blank after omission (or every section is blank when the rubric has no diff section). That gives `skipReason: "empty_content"`.
5. Dimensions come from `rubric.anchors.dimensions` (ids and order). The JSON schema `level.enum` is `scale.min..scale.max`. `state = scored` when every dimension scored. `schemaName: "rubric_score"`.
6. `sessionId = "quality:" + rubric.id + ":" + rubric.version + ":" + key.source + ":" + key.ref + "@" + key.version`.
7. Unchanged: reasoning off, `MAX_TOKENS`, `fitScore` clipping, per-call estimate and cap, retry once (`retryable`), cost accounting, `swapOrder`, system prompt identical across the dimension calls (cache-stable prefix).

### 2.6 Storage: migration pairs and repository

**Step 1, `packages/db/drizzle/tenant/0046_evals.sql` + `_journal.json` entry, and `packages/db/migrations/sqlite/space/0022_evals.sql`.** Additive: these do not drop anything.

```sql
CREATE TABLE eval_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),            -- sqlite: TEXT PRIMARY KEY NOT NULL
  source TEXT NOT NULL CONSTRAINT eval_results_source_check CHECK (length(source) > 0),
  subject_ref TEXT NOT NULL CONSTRAINT eval_results_subject_ref_check CHECK (length(subject_ref) > 0),
  subject_version TEXT NOT NULL CONSTRAINT eval_results_subject_version_check CHECK (length(subject_version) > 0),
  base_version TEXT,
  subject_at TIMESTAMPTZ NOT NULL,                          -- sqlite: TEXT
  subject_meta JSONB NOT NULL DEFAULT '{}'::jsonb,           -- sqlite: TEXT NOT NULL DEFAULT '{}'
  rubric_id TEXT NOT NULL,
  rubric_version TEXT NOT NULL,
  rubric_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CONSTRAINT eval_results_state_check CHECK (state IN ('pending', 'scored', 'partial', 'failed', 'skipped')),
  skip_reason TEXT CONSTRAINT eval_results_skip_reason_check CHECK (skip_reason IN ('no_openrouter_key', 'budget', 'cost_cap', 'empty_content')),
  error_message TEXT,
  judge_model TEXT NOT NULL,
  judge_provider TEXT NOT NULL,
  content_truncated BOOLEAN NOT NULL DEFAULT false,         -- sqlite: INTEGER NOT NULL DEFAULT 0
  static_delta JSONB,                                       -- sqlite: TEXT
  rubric_scores JSONB,                                      -- sqlite: TEXT
  cost_microusd BIGINT NOT NULL DEFAULT 0 CONSTRAINT eval_results_cost_check CHECK (cost_microusd >= 0),
  scored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),            -- sqlite: as 0020_pr_quality.sql
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT eval_results_subject_rubric_uq UNIQUE (source, subject_ref, subject_version, rubric_id, rubric_version)
);
CREATE INDEX eval_results_subject_at_idx ON eval_results (subject_at DESC, source, subject_ref);
CREATE TABLE eval_defect_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL,
  subject_ref TEXT NOT NULL,
  defect_kind TEXT NOT NULL CONSTRAINT eval_defect_links_kind_check CHECK (defect_kind IN ('revert', 'fix', 'issue')),
  defect_ref TEXT NOT NULL,
  defect_url TEXT NOT NULL,
  tier INTEGER NOT NULL CONSTRAINT eval_defect_links_tier_check CHECK (tier IN (1, 2)),
  confidence TEXT NOT NULL CONSTRAINT eval_defect_links_confidence_check CHECK (confidence IN ('high', 'medium')),
  evidence TEXT NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT eval_defect_links_uq UNIQUE (source, subject_ref, defect_kind, defect_ref)
);
```
(The unique constraints' leading columns serve the per-subject lookups; no extra index.)

**Step 4, `0047_drop_pr_quality.sql` (tenant + journal) and `0023_drop_pr_quality.sql` (sqlite):** `DROP TABLE IF EXISTS pr_escaped_defects; DROP TABLE IF EXISTS pr_quality;`. These are new files: `0044`/`0020` are never edited. If another v0.5.2 PR takes these numbers first, the builder renumbers when merging.

**Repository `packages/db/src/repos/evals.ts`** (exported via `spaceFns` in `packages/db/src/index.ts`; mirror `repos/quality.ts`: `table()`, `insertInto`, `setExcluded`, `readLimit`):

```ts
export type EvalResultRow = Omit<EvalResultRecord, "subjectAt" | "scoredAt" | "createdAt" | "updatedAt"> &
  { subjectAt: Date; scoredAt: Date | null; createdAt: Date; updatedAt: Date };
export type EvalResultInput = Omit<EvalResultRow, "id" | "createdAt" | "updatedAt">;
export type EvalResultKey = Pick<EvalResultRow, "source" | "subjectRef" | "subjectVersion" | "rubricId" | "rubricVersion">;
export type EvalDefectLinkRow = Omit<EvalDefectLink, "detectedAt"> & { detectedAt: Date };
export type EvalDefectLinkInput = Omit<EvalDefectLinkRow, "id" | "detectedAt">;

getEvalResult(db, q: { source; subjectRef; rubricId; rubricVersion?; subjectVersion? }): Promise<EvalResultRow | null>
  // ORDER BY subject_at DESC, length(rubric_version) DESC, rubric_version DESC, updated_at DESC LIMIT 1
listEvalResults(db, q?: { source?; subjectRefs?; rubricId?; since?; until?; limit? }) // by subject_at DESC; limit ≤ 500
upsertEvalResult(db, input: EvalResultInput): Promise<EvalResultRow>
  // ON CONFLICT (5-key) DO UPDATE SET every column but static_delta,
  //   static_delta = COALESCE(eval_results.static_delta, excluded.static_delta)
mergeEvalStaticDelta(db, q: EvalResultKey & { staticDelta: StaticDelta }): Promise<EvalResultRow | null>
recordEvalDefectLink(db, input: EvalDefectLinkInput): Promise<EvalDefectLinkRow | null> // ON CONFLICT DO NOTHING
listEvalDefectLinks(db, q?: { source?; subjectRefs?; since?; limit? })
```
`settings-tables.ts`: `eval_results` and `eval_defect_links` are `"work history"` (step 1; step 4 removes the `pr_*` entries).

### 2.7 Core service: `apps/api/src/evals/service.ts` (step 4; replaces `apps/api/src/quality/`)

```ts
export interface EvalTarget { rubricId: string; source: string; ref: string }
createEvals(options: {
  source(id: string): EvalSubjectSource | null;
  mirror?(space: SpaceRef, repository: string): Promise<ReadGit | null>; // compose's findMirror
  judge?: FixtureJudge;  // { checkBudget(space, subject, estimate); score(space, subject, content, maxMicrousd) }
  redactor: Pick<Redactor, "redactJson">;
}): {
  read(space, target): Promise<{ result: EvalResultRow | null; defectLinks: EvalDefectLinkRow[] }>;
  score(space, target, o?: { force?; automatic?; signal? }): Promise<EvalResultRow | null>; // null: not ready
  upload(space, target, body: z.infer<typeof evalStaticUploadSchema>): Promise<EvalResultRow>;
}
```
- Resolve: `evalRubric(target.rubricId)`, else `notFound("Rubric")`. `options.source(target.source)`, else `notFound("Eval source")`. `canonicalRef`, else `invalid("The source does not recognise this subject reference.")`. With the `evals` dep missing, routes answer `service_unavailable` "Evals are unavailable.". A source throw from `confirm` becomes `ApiError("upstream_error", "The source could not confirm this subject.")` with no upstream text.
- Lock key `JSON.stringify([space.id, source, canonicalRef, rubricId, rubricVersion])`.
- Idempotent skip (as today) when the latest row has the same `subjectVersion`, the same `baseVersion`, the same canonical `subjectMeta`, the same `rubricSha256`, and `state !== "pending"`, and `(!force || automatic)`.
- Static delta only when `subject.baseVersion`. Order: local mirror (`source.repository` → `mirror` → `bareStatic`), then `remoteStatic(source, space, subject)` (today's `githubStatic` body over `changedFiles`/`fileText`, 40-file cap, `sourcePath` filter on `path` or `before`). Failures give null, as today.
- Fixture judge path: same behaviour as `scoreFixture`, with `source.content()` in place of `pullDiff`.
- Defects: `source.defectLinks(space, subject, blame)`, with `blame` bound to `blamedLines(mirror, subject, expectedFiles)` when a mirror exists.
- Re-confirm: a changed subject (canonical JSON, dates as ISO) gives `conflict("The subject changed. Try again.")`, and a changed latest recorded version gives `conflict("The recorded subject changed. Try again.")`. Then it records the defects and upserts.
- `apps/api/src/evals/static.ts` = `bare-static.ts` minus `githubStatic`, typed on `{ version: string; baseVersion: string }`, plus `remoteStatic`.
- `compose.ts`: `createEvals({ source: (id) => kernel.services.maybe(evalSourceKey(id)) ?? null, mirror: findMirror, redactor })`. It listens to `"evals.subject.ready"`, and for each `evalRubricsFor(kind)` calls `evals.score(space, { rubricId, source, ref }, { automatic: true, signal })`. Scorecard evidence: `kernel.services.maybe(ScorecardEvidenceSource)?.read(...)` with today's `unavailable` fallback.
- `deps.ts`: `evals?: EvalsService` replaces `quality?: QualityService`.

### 2.8 HTTP (step 5): `apps/api/src/modules/evals/evals.routes.ts` (replaces `modules/quality/`)

| Method & path | Body | Gate | Returns |
|---|---|---|---|
| `GET /api/evals/:rubric/:source/:subjectRef` | — | space member | `{ result, defectLinks }` |
| `POST /api/evals/:rubric/:source/:subjectRef/score` | `{ force?: boolean }` or empty | `requireSpaceOwner` | row, or `{ state: "skipped", skipReason: "not_ready" }` |
| `POST /api/evals/:rubric/:source/:subjectRef/static` (bodyLimit 256 KiB) | `evalStaticUploadSchema` | `requireSpaceOwner` | row |
| `GET /api/quality/prs/:owner/:repo/:number` | — | member | same as generic with `pr-quality`, `github`, `${owner}/${repo}#${number}` |
| `POST /api/quality/prs/:owner/:repo/:number/score` | as generic | owner | as generic |
| `POST /api/quality/prs/:owner/:repo/:number/static` | `{ baseSha, mergeSha: /^[a-f0-9]{40}$/, staticDelta }` | owner | maps to `{ subjectVersion: mergeSha, baseVersion: baseSha, staticDelta }` |

Params: `rubric` and `source` match `/^[a-z0-9][a-z0-9-]{0,63}$/`. `subjectRef` is a string of 1..300 chars, and the client percent-encodes it. Verified on Fastify 5.12.7: `/api/evals/pr-quality/github/acme%2Fapp%2312` gives `subjectRef = "acme/app#12"`, and `/score` still routes. Alias params: `owner` ≤ 39, `repo` ≤ 100, `number` matches `/^[1-9]\d{0,9}$/` and is ≤ 2147483647. The alias does no GitHub validation of its own: `canonicalRef` does it. The alias keeps today's owner-only messages. The response shape is the generic one on both paths.

### 2.9 Guard (step 6): `scripts/evals-boundary.mjs [--strict]` + `scripts/evals-boundary.test.mjs`, added to root `lint:root` after `package-edges.mjs --strict`

Same layout as `scripts/db-boundary.mjs`: it exports `check(root)` and returns `[{ file, line, message }]`. It reads `import … from`, `export … from`, `import(…)` and `import type`.

- **Strict set:** `apps/api/src/evals/**`, `apps/api/src/modules/evals/**`, `packages/base/src/evals.ts`, `packages/kernel/src/points/evals.ts`, `packages/shared/src/evals.ts`, `packages/shared/src/rubrics/**`, `packages/db/src/repos/evals.ts`, `packages/router/src/quality-judge.ts`.
- **Scorecard set:** `apps/api/src/scorecard/**`.
- Rules for both sets:
  - **R1:** a specifier matching `^@polvo/plugin-`.
  - **R2:** a relative specifier that resolves into `apps/api/src/plugins/`.
  - **R3:** an imported or re-exported binding whose name matches `/^Git[Hh]ub/`.
- Strict set only:
  - **R4:** any binding whose name matches `/github/i`.
  - **R5:** the specifier `@polvo/db/github`.
- Every guarded path must exist, and the strict set must hold at least one file. A missing path fails ("a guarded path is gone"), so the guard cannot go stale after a rename.
- No allow-list. The scorecard keeps lowercase core helpers (`githubFullName`, `parseGithubRemote`, `@polvo/db/github` ledger reads), which is known, accepted coupling outside #602's fence.

### Patterns to mirror
- Kernel point: `packages/kernel/src/points/voice.ts` (`VoiceKeys`), provided in plugin `load` like `packages/plugins/github/src/plugin.ts:208-210`.
- Repo: `packages/db/src/repos/quality.ts` (whole file), `spaceFns` export in `packages/db/src/index.ts:534-541`.
- Migration pair + journal: commit `88dfc89b8`.
- Event declaration and emit: `packages/plugins/github/src/work.ts:34-38`, `trigger.ts:118-123`. `manifest.uses.emits` is enforced (`packages/kernel/src/runtime/events.ts:101`).
- Boundary script and test: `scripts/db-boundary.mjs`, `scripts/db-boundary.test.mjs`. Layout test style: `apps/api/test/module-layout.test.ts`.

## 3. Failure Modes & Invariants

- **No PR or GitHub naming in core evals.** The only GitHub words left are string data: the source id `"github"` and the PR rubric's labels. R1–R5 enforce it.
- **Hash.** `pr-quality` `rubricSha256` stays `2038627…c7c`. A shared test pins it.
- **Idempotency.** Re-scoring the same subject version, baseline, meta and rubric hash is a no-op unless forced and manual. Defect links are first-sighting-wins (`DO NOTHING`). The upsert never drops a stored static delta for the same version.
- **Trust edge.** Source text (sections) is untrusted unless the source built it from structured fields (`pr_summary`). Errors from a source never leak upstream text into responses or stored rows. Owner gating on every write. `redactJson` on stored static deltas and scores, as today.
- **Plugin off.** `confirm` throws `GitHubOff`, which becomes `upstream_error`. A source not loaded gives 404. Scorecard evidence falls back to `unavailable`, as today.
- **Must not break.**
  - Scorecard (#513) output and its tests (`apps/api/test/scorecard.test.ts`, `contract/scorecard.test.ts`) keep their assertions on the DTO. Only fixtures change.
  - The judge tests for reasoning off, clipping, cost cap, retry once and the shared prefix.
  - `scripts/pr-quality-judge.mjs` still posts to the alias `/static` route unchanged.
  - `apps/api/test/fixtures/route-table.txt` gains the 3 generic routes and keeps the 3 alias routes.
- **Transient duplication.** Steps 0–3 add the new pieces beside the old ones (plugin copies of provenance and defects, new tables beside `pr_*`). Step 4 deletes the old ones. The branch is green after every step.
- **Known extra read.** The plugin re-reads the pull in `content()` and `defectLinks()` instead of the service passing a GitHub `pull` through core: one more GET per scoring, only on closed PRs.

## 4. Implementation DAG Seams

Sub-issues: step 0 #603, 1 #604, 2 #605, 3 #606, 4 #607 (Ayan); 5 #608, 6 #609 (Mini).

```
0 ──┬── 1 ──┐
    ├── 2 ──┼── 4 ──┬── 5
    └── 3 ──┘       └── 6   (6 builds in parallel with 5; it merges after 5, because the guard requires modules/evals to exist)
```
4 depends on 3 as well as on 1 and 2 (a change from #602's table). Step 4 deletes `packages/shared/src/quality.ts` and moves its last importers. The script move belongs to step 3, which needs the PR sections builder from step 0.

| Step | Owns (only these) | Must not touch |
|---|---|---|
| 0 | `packages/base/src/evals.ts`, base `index.ts`; `packages/kernel/src/points/evals.ts`, kernel `index.ts`; `packages/shared/src/evals.ts`, `rubrics/pr-quality.ts`, shared `index.ts`, `packages/shared/test/evals.test.ts`; `packages/plugins/github/src/eval-sections.ts`, plugin `index.ts`, `packages/plugins/github/test/eval-sections.test.ts` | anything existing besides the index export lines, plus one line in `packages/shared/src/quality.ts`: `export { canonicalRubricJson } from "./evals.js"` (one definition) |
| 1 | `packages/db/drizzle/tenant/0046_evals.sql`, `meta/_journal.json`, `packages/db/migrations/sqlite/space/0022_evals.sql`, `packages/db/src/repos/evals.ts`, db `index.ts`, `usecases/settings-tables.ts`, `packages/db/test/evals.test.ts`, `packages/db/test/migrate.test.ts` | `repos/quality.ts`, `0044`/`0020` |
| 2 | `packages/plugins/github/src/{eval-source,eval-provenance,eval-defects}.ts`, `scorecard.ts`, `scorecard-api.ts`, `plugin.ts` (provide + emits), `trigger.ts` (emit), plugin tests `eval-source.test.ts`, `eval-provenance.test.ts`, `trigger.test.ts`, `scorecard-api.test.ts` | `work.ts`, `index.ts`, `apps/**` |
| 3 | `packages/router/src/quality-judge.ts`, router `index.ts` (if exports change), `packages/router/test/quality-judge.test.ts`, `scripts/pr-quality-judge.mjs`, `scripts/pr-quality-calibrate.mjs` (+ its test if needed) | `packages/shared/**`, `apps/**` |
| 4 | `apps/api/src/evals/**` (new), delete `apps/api/src/quality/**`; `apps/api/src/scorecard/{evidence,metrics}.ts`, `apps/api/src/dto/scorecard.ts`, `compose.ts`, `deps.ts`, `modules/quality/quality.routes.ts` (minimal adapt); `packages/plugins/github/src/work.ts` (drop `scorecardEvidence`); `0047`/`0023` drop pair + journal, delete `repos/quality.ts` + its exports + `packages/db/test/quality.test.ts`, settings-tables and migrate list; delete `packages/shared/src/quality.ts` + `test/quality.test.ts` + exports; api tests listed in the issue | `app.ts`, `modules/evals/**`, router, `scripts/**` |
| 5 | `apps/api/src/modules/evals/evals.routes.ts`, delete `modules/quality/`, `apps/api/src/app.ts` (import + register), `apps/api/test/fixtures/route-table.txt`, `apps/api/test/contract/evals.test.ts`, `apps/api/test/contract/quality.test.ts`, `changes/602-evals-seam.md` | everything else |
| 6 | `scripts/evals-boundary.mjs`, `scripts/evals-boundary.test.mjs`, root `package.json` (`lint:root` only) | everything else, workflow files |

**Verification surface for Vero (whole PR).**
- `pnpm lint:root` passes, including `evals-boundary --strict`. The planted-violation tests fail as designed.
- `POLVO_TEST_DB=sqlite` and PG test runs of `@polvo/db` (evals + migrate), `@polvo/shared` (hash pin), `@polvo/router` (judge), `@polvo/plugin-github`, and `@polvo/api` (evals service, static, scorecard, contract evals and quality alias, route table).
- `rg -n "pr_quality|PrQuality|PrEscaped|prStatic|GitHubWorkService" apps/api/src/{evals,scorecard} packages/{base,kernel,shared,db,router}/src` finds nothing beyond `0044`/`0020`/`0047`/`0023` SQL and the `PR_QUALITY_RUBRIC*` constants.
- The scorecard DTO is unchanged: the `contract/scorecard.test.ts` assertions are unchanged.
