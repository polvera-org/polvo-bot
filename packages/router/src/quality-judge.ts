import {
  EVAL_TRUNCATION_LABEL,
  sleep,
  type EvalDiffStat,
  type EvalRubric,
  type EvalSection,
  type EvalSubjectKey,
} from "@polvo/base";
import { sha256Hex } from "@polvo/base/node";

import {
  chat,
  DEFAULT_BASE_URL,
  parseFirstJsonObject,
  type ChatRequest,
  type ChatResult,
  type FetchLike,
} from "./client.js";

export const DEFAULT_QUALITY_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const DEFAULT_QUALITY_PROVIDER = "deepinfra/fp8";
export const DEFAULT_QUALITY_MAX_PR_MICROUSD = 100_000;
export const QUALITY_MONTHLY_REFERENCE_MICROUSD = 4_000_000;
const DIFF_LIMIT = 200_000;
// Room for one answer with reasoning off: real answers ran to ~650 tokens before fitting.
const MAX_TOKENS = 2048;
const TEXT_MAX = 240;
const EVIDENCE_MAX = 6;

type Score = { evidence: string[]; level: number; reason: string };
type Tokens = { prompt: number; completion: number; cached: number };

export interface QualityJudgeInput {
  rubric: EvalRubric;
  subject: { key: EvalSubjectKey; kind: string; sections: EvalSection[]; redact?: string[] };
}

export interface QualityJudgeOptions {
  apiKey: string | null;
  baseUrl?: string;
  fetch?: FetchLike;
  model?: string;
  provider?: string;
  temperature?: number | null;
  maxPrMicrousd?: number;
  estimateCallMicrousd?: (input: { promptTokens: number; maxCompletionTokens: number }) => number;
  swapOrder?: boolean;
  // Supplied by the caller from @polvo/shared, which is outside the router's dependency graph.
  canonicalRubricJson: (anchors: unknown) => string;
  parseScore: (value: unknown) => Score | null;
}

export interface QualityJudgeResult {
  state: "scored" | "partial" | "failed" | "skipped";
  skipReason: "no_openrouter_key" | "cost_cap" | "empty_content" | null;
  scores: { dimensions: Record<string, Score | null>; tokens?: Tokens };
  errors: Record<string, string>;
  costMicrousd: number;
  model: string;
  provider: string;
  rubricVersion: string;
  rubricSha256: string;
  contentTruncated: boolean;
}

function scoreSchemaOf(scale: { min: number; max: number }) {
  const levels: number[] = [];
  for (let level = scale.min; level <= scale.max; level++) levels.push(level);
  return {
    type: "object",
    additionalProperties: false,
    required: ["evidence", "level", "reason"],
    properties: {
      evidence: {
        type: "array",
        minItems: 1,
        maxItems: EVIDENCE_MAX,
        items: { type: "string", minLength: 1, maxLength: TEXT_MAX },
      },
      level: { type: "integer", enum: levels },
      reason: { type: "string", minLength: 1, maxLength: TEXT_MAX },
    },
  };
}

function clipText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= TEXT_MAX) return trimmed;
  let end = TEXT_MAX - 1;
  // Do not split a surrogate pair.
  if (/[\uD800-\uDBFF]/.test(trimmed[end - 1] ?? "")) end--;
  return trimmed.slice(0, end).trimEnd() + "…";
}

// The provider keeps the schema's shape but not its maxLength or maxItems.
// Fit the text to them so an over-long answer keeps its level.
function fitScore(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const { evidence, reason } = value as Record<string, unknown>;
  return {
    ...value,
    ...(Array.isArray(evidence)
      ? {
          evidence: evidence
            .slice(0, EVIDENCE_MAX)
            .map((item: unknown) => (typeof item === "string" ? clipText(item) : item)),
        }
      : {}),
    ...(typeof reason === "string" ? { reason: clipText(reason.replace(/\s+/g, " ")) } : {}),
  };
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scrubber(redact: readonly string[], labels: readonly string[]) {
  const patterns = redact
    .map((name) => name.trim())
    .filter((name) => name.length >= 3)
    .sort((a, b) => b.length - a.length)
    .map(escapePattern);
  const identity = patterns.length
    ? new RegExp("(?<![\\w-])(?:" + patterns.join("|") + ")(?![\\w-])", "gi")
    : null;
  const tags = new RegExp(
    "<\\/?\\s*(?:" + [...labels, EVAL_TRUNCATION_LABEL].map(escapePattern).join("|") + ")\\s*>",
    "gi",
  );
  return (text: string, preserveLines = false) => {
    const erase = (match: string) => (preserveLines ? match.replace(/[^\r\n]/g, " ") : "");
    const result = text
      .replace(/<!--[^]*?(?:-->|$)/g, erase)
      .replace(/^.*\[auto-(?:review|fix)\].*$/gim, erase)
      .replace(tags, (tag) => "&lt;" + tag.slice(1));
    return identity ? result.replace(identity, "[redacted]") : result;
  };
}

const OMIT =
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock)$|(?:^|\/)dist\/|\.(?:snap|png|jpe?g|webp|ico|woff2|gif|pdf)$/i;
const TEST = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[^/]+$/;

function changes(lines: string[]) {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.startsWith("+")) additions++;
    if (line.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}

function diffPath(header: string, beforeHunks: string[]): string {
  const markers = [
    beforeHunks.find((line) => line.startsWith("rename to "))?.slice(10),
    beforeHunks.find((line) => line.startsWith("+++ "))?.slice(4),
    beforeHunks.find((line) => line.startsWith("--- "))?.slice(4),
  ];
  const markedPath = markers.find((name) => name && name !== "/dev/null");
  const raw = markedPath ?? / (?:"b\/(.*)"|b\/(.*))$/.exec(header)?.slice(1).find(Boolean) ?? "";
  const unquoted = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  if (!markedPath || beforeHunks.some((line) => line.startsWith("rename to "))) return unquoted;
  return unquoted.replace(/^[ab]\//, "").replace(/\t$/, "");
}

function diffParts(section: EvalSection, scrub: ReturnType<typeof scrubber>) {
  const stats = new Map<string, EvalDiffStat>(section.diffStats?.map((file) => [file.path, file]));
  const omitted: string[] = [];
  const files: { owner: string; path: string; text: string; lines: string[] }[] = [];
  for (const part of section.text.split(/(?=^diff --git )/m)) {
    if (!part.startsWith("diff --git ")) continue;
    const lines = part.split("\n");
    const firstHunk = lines.findIndex((line) => line.startsWith("@@"));
    const beforeHunks = firstHunk === -1 ? lines : lines.slice(0, firstHunk);
    const path = diffPath(lines[0] ?? "", beforeHunks);
    const fileStats = stats.get(path);
    const hunks = firstHunk === -1 ? [] : lines.slice(firstHunk);
    if (
      OMIT.test(path) ||
      fileStats?.binary ||
      beforeHunks.some((line) => /^(?:Binary files |GIT binary patch)/.test(line))
    ) {
      const { additions, deletions } = fileStats ?? changes(hunks);
      omitted.push(`${scrub(path)} (+${additions}/-${deletions})`);
    } else {
      files.push({ owner: section.label, path, text: scrub(part, true), lines: hunks });
    }
  }
  return { files, omitted };
}

function checkShape({ rubric, subject }: QualityJudgeInput) {
  if (subject.kind !== rubric.subjectKind) {
    throw new Error(
      `Subject kind ${subject.kind} does not match rubric kind ${rubric.subjectKind}`,
    );
  }
  const labels = rubric.sections.map((spec) => spec.label);
  if (labels.includes(EVAL_TRUNCATION_LABEL)) {
    throw new Error(`Rubric ${rubric.id} uses the reserved label ${EVAL_TRUNCATION_LABEL}`);
  }
  const given = subject.sections.map((section) => section.label);
  if (
    given.length !== labels.length ||
    new Set(given).size !== given.length ||
    labels.some((label) => !given.includes(label))
  ) {
    throw new Error(
      `Subject sections [${given.join(", ")}] do not match rubric sections [${labels.join(", ")}]`,
    );
  }
  return labels;
}

function promptOf(input: QualityJudgeInput) {
  const { rubric, subject } = input;
  const labels = checkShape(input);
  const scrub = scrubber(subject.redact ?? [], labels);
  const omitted: string[] = [];
  const diffs = new Map<string, ReturnType<typeof diffParts>>();
  for (const spec of rubric.sections) {
    if (spec.format !== "diff") continue;
    const section = subject.sections.find((entry) => entry.label === spec.label)!;
    const parts = diffParts(section, scrub);
    omitted.push(...parts.omitted);
    diffs.set(spec.label, parts);
  }
  // The budget is shared by every diff section; tests go last when it overflows.
  const files = [...diffs.values()].flatMap((parts) => parts.files);
  const length = files.reduce((sum, file) => sum + file.text.length, 0);
  const diffTruncated = length > DIFF_LIMIT;
  if (diffTruncated) files.sort((a, b) => Number(TEST.test(a.path)) - Number(TEST.test(b.path)));
  const texts = new Map<string, string>();
  const markers: string[] = [];
  let used = 0;
  for (const file of files) {
    const room = Math.max(0, DIFF_LIMIT - used);
    let kept = file.text;
    if (file.text.length > room) {
      const end = file.text.slice(0, room).lastIndexOf("\n") + 1;
      kept = file.text.slice(0, end);
      const keptLines = kept.split("\n");
      keptLines.pop();
      const hunk = keptLines.findIndex((line) => line.startsWith("@@"));
      const keptHunks = hunk < 0 ? 0 : keptLines.length - hunk;
      const { additions, deletions } = changes(file.lines.slice(keptHunks));
      markers.push(`${scrub(file.path)} [truncated: +${additions}/-${deletions} lines omitted]`);
    }
    used += kept.length;
    texts.set(file.owner, (texts.get(file.owner) ?? "") + kept);
  }
  const system = [...rubric.instructions];
  let diffBlank = true;
  let textBlank = true;
  for (const spec of rubric.sections) {
    const section = subject.sections.find((entry) => entry.label === spec.label)!;
    if (spec.format === "diff") {
      const text = texts.get(spec.label) ?? "";
      if (text.trim()) diffBlank = false;
      system.push(`<${spec.label}>\n${text}\n</${spec.label}>`);
    } else {
      if (section.text.trim()) textBlank = false;
      system.push(
        `<${spec.label}>${section.trusted ? section.text : scrub(section.text)}</${spec.label}>`,
      );
    }
  }
  if (omitted.length || diffTruncated) {
    system.push(
      `<${EVAL_TRUNCATION_LABEL}>${JSON.stringify({
        omitted_files: omitted,
        diff_truncated: diffTruncated,
        truncated_files: markers,
      })}</${EVAL_TRUNCATION_LABEL}>`,
    );
  }
  return {
    system: system.join("\n"),
    contentTruncated: diffTruncated,
    empty: diffs.size ? diffBlank : textBlank,
  };
}

function retryable(result: ChatResult) {
  return (
    result.ok ||
    result.failure === "empty" ||
    result.failure === "timeout" ||
    (result.failure === "http" && /^http (429|5\d\d)$/.test(result.detail))
  );
}

const JUDGE_PRICE_REFERENCES = new Map<string, readonly [number, number]>([
  [`${DEFAULT_QUALITY_MODEL}|${DEFAULT_QUALITY_PROVIDER}`, [0.098, 0.294]],
  ["anthropic/claude-haiku-5.5-20261007|anthropic", [0.125, 0.5]],
  ["anthropic/claude-haiku-5.5-20261007|google-vertex/global", [0.125, 0.5]],
  ["openai/gpt-6.1-terra-20261026|openai/flex", [0.5, 2.5]],
  ["openai/gpt-6.1-terra-20261026|openai", [1, 5]],
]);

function estimate(options: QualityJudgeOptions, request: ChatRequest) {
  // Uncached pricing in micro-USD per token, including the cache-write rate where higher.
  // Bytes bound the text's token count. Include room for message framing and schema wrappers.
  const promptTokens =
    Buffer.byteLength(request.system + request.user + JSON.stringify(request.schema)) + 128;
  const custom = options.estimateCallMicrousd?.({ promptTokens, maxCompletionTokens: MAX_TOKENS });
  if (custom !== undefined) return custom;
  const [input, output] = JUDGE_PRICE_REFERENCES.get(
    `${request.model}|${request.provider?.order[0]}`,
  ) ?? [Infinity, Infinity];
  return Math.ceil(promptTokens * input + MAX_TOKENS * output);
}

function account(result: QualityJudgeResult, response: ChatResult) {
  result.costMicrousd += response.costMicrousd;
  if (!response.ok || !response.usage) return;
  const tokens = (result.scores.tokens ??= { prompt: 0, completion: 0, cached: 0 });
  tokens.prompt += response.usage.promptTokens;
  tokens.completion += response.usage.completionTokens;
  tokens.cached += response.usage.cachedTokens;
}

export async function judgeQuality(
  input: QualityJudgeInput,
  options: QualityJudgeOptions,
): Promise<QualityJudgeResult> {
  const { rubric, subject } = input;
  const model = options.model ?? DEFAULT_QUALITY_MODEL;
  const provider = options.provider ?? DEFAULT_QUALITY_PROVIDER;
  const prompt = promptOf(input);
  const dimensions = rubric.anchors.dimensions;
  const result: QualityJudgeResult = {
    model,
    provider,
    rubricVersion: rubric.version,
    rubricSha256: sha256Hex(options.canonicalRubricJson(rubric.anchors)),
    contentTruncated: prompt.contentTruncated,
    costMicrousd: 0,
    state: "skipped",
    skipReason: null,
    errors: {},
    scores: { dimensions: Object.fromEntries(dimensions.map(({ id }) => [id, null])) },
  };
  const apiKey = options.apiKey?.trim();
  if (!apiKey || prompt.empty) {
    result.skipReason = apiKey ? "empty_content" : "no_openrouter_key";
    return result;
  }
  const cap = options.maxPrMicrousd ?? DEFAULT_QUALITY_MAX_PR_MICROUSD;
  const { source, ref, version } = subject.key;
  const sessionId = `quality:${rubric.id}:${rubric.version}:${source}:${ref}@${version}`;
  const request: Omit<ChatRequest, "user"> = {
    apiKey,
    fetch: options.fetch ?? fetch,
    baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
    model,
    provider: { order: [provider], allow_fallbacks: false },
    temperature: options.temperature,
    sessionId,
    // With reasoning on, large diffs reasoned until max_tokens without answering.
    reasoning: { enabled: false },
    system: prompt.system,
    schemaName: "rubric_score",
    schema: scoreSchemaOf(rubric.anchors.scale),
    maxTokens: MAX_TOKENS,
    timeoutMs: 60_000,
  };
  const budget = { cap, unreconciled: 0 };
  let scored = 0;
  for (const { id } of dimensions) {
    const user = dimensionPrompt(options, rubric, id);
    await scoreDimension({ ...request, user }, { id, options, result, budget });
    if (result.scores.dimensions[id]) scored++;
    if (result.skipReason) break;
  }
  result.state =
    scored === dimensions.length
      ? "scored"
      : scored
        ? "partial"
        : result.skipReason
          ? "skipped"
          : "failed";
  return result;
}

function dimensionPrompt(options: QualityJudgeOptions, rubric: EvalRubric, id: string): string {
  const dimension = rubric.anchors.dimensions.find((entry) => entry.id === id);
  if (!dimension) throw new Error(`Missing rubric dimension: ${id}`);
  const { title, question, levels } = dimension;
  return (
    JSON.stringify({
      title,
      question,
      levels: options.swapOrder ? levels.slice().reverse() : levels,
    }) +
    "\nReturn one JSON object with evidence first, then level and reason." +
    ` Keep each evidence item and the reason under ${TEXT_MAX} characters.`
  );
}

async function scoreDimension(
  request: ChatRequest,
  context: {
    id: string;
    options: QualityJudgeOptions;
    result: QualityJudgeResult;
    budget: { cap: number; unreconciled: number };
  },
) {
  const { id, options, result, budget } = context;
  const projected = estimate(options, request);
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = budget.cap - result.costMicrousd - budget.unreconciled;
    if (
      !Number.isFinite(projected) ||
      projected < 0 ||
      !Number.isSafeInteger(budget.cap) ||
      remaining <= 0 ||
      projected > remaining
    ) {
      result.skipReason = "cost_cap";
      return;
    }
    if (attempt) await sleep(1500);
    const response = await chat(request);
    account(result, response);
    // Keep budget for requests that may have incurred a charge without reporting it.
    if (response.costMicrousd === 0) budget.unreconciled += projected;
    const score = response.ok
      ? options.parseScore(fitScore(parseFirstJsonObject(response.content)))
      : null;
    if (score) {
      result.scores.dimensions[id] = score;
      delete result.errors[id];
      return;
    }
    result.errors[id] = response.ok ? "invalid_output" : response.failure;
    if (!retryable(response)) return;
  }
}
