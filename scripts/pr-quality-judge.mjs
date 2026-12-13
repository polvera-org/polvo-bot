import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { computeStaticDelta } from "./pr-static-delta.mjs";

const REPO = /^[a-z\d][a-z\d-]*\/(?!\.{1,2}$)[\w.-]+$/i;
const FULL_SHA = /^[a-f0-9]{40}$/;
const SHA = /^[a-f0-9]{7,40}$/i;
const INSIDERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const MAX_BUFFER = 64 * 1024 * 1024;

function github(endpoint, accept = "application/vnd.github+json") {
  try {
    return execFileSync("gh", ["api", endpoint, "-H", `Accept: ${accept}`], {
      encoding: "utf8",
      maxBuffer: MAX_BUFFER,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    // The endpoint is constructed from public refs. Discard provider output and headers.
    throw new Error(`GitHub could not read ${endpoint}`);
  }
}

function issueNumbers(pull) {
  const numbers = new Set();
  const sameRepo = pull.base.repo.full_name.toLowerCase();
  for (const match of (pull.body ?? "").matchAll(
    /(?<![\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|part\s+of)\s*:?\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)(?![\w-])/gi,
  )) {
    if (!match[1] || match[1].toLowerCase() === sameRepo) numbers.add(Number(match[2]));
  }
  return [...numbers];
}

function linkedIssues(root, numbers) {
  const issues = [];
  for (const number of numbers) {
    if (issues.length === 2) break;
    if (!Number.isSafeInteger(number) || number <= 0)
      throw new Error("Invalid linked issue number");
    const issue = JSON.parse(github(`${root}/issues/${number}`));
    if (!issue.pull_request && INSIDERS.has(issue.author_association)) {
      issues.push({ title: issue.title, body: issue.body ?? "", insider: true });
    }
  }
  return issues;
}

function loadSnapshot({ repo, pr, base, head, upload }) {
  if (!REPO.test(repo) || !Number.isSafeInteger(pr) || pr <= 0)
    throw new Error("Supply --repo owner/name and --pr NUMBER");
  if (upload !== undefined && (base !== undefined || head !== undefined)) {
    throw new Error("--upload does not accept --base or --head");
  }
  if (Boolean(base) !== Boolean(head) || (base && (!SHA.test(base) || !SHA.test(head)))) {
    throw new Error("--base and --head must both be commit SHAs");
  }
  const root = `repos/${repo}`;
  const pull = JSON.parse(github(`${root}/pulls/${pr}`));
  if (upload !== undefined && (pull.merged !== true || pull.state !== "closed" || pull.number !== pr ||
    pull.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase())) {
    throw new Error("Static upload requires a merged pull request in the requested repository");
  }
  if (!pull.merged && !head) return null;
  const mergeSha = head ?? pull.merge_commit_sha;
  if (!head && !FULL_SHA.test(mergeSha ?? "")) throw new Error("GitHub did not confirm the merge SHA");
  const commit = JSON.parse(github(`${root}/commits/${mergeSha}`));
  if (!head && (commit.sha !== mergeSha || !Array.isArray(commit.parents) || !commit.parents.length || commit.parents.length > 16 ||
    commit.parents.some((parent) => !FULL_SHA.test(parent?.sha ?? "") || parent.sha === mergeSha) ||
    (commit.parents.length === 1 && pull.commits !== 1))) {
    throw new Error("GitHub could not verify the merge baseline. This includes single-parent merges of multiple PR commits, such as some squash merges.");
  }
  const baseSha = base ?? commit.parents[0]?.sha;
  if (!baseSha) throw new Error("The snapshot does not have a base commit");
  return { root, pull, commit, input: { repo, prNumber: pr, mergeSha: commit.sha, baseSha } };
}

export function loadQualityInput(params) {
  const snapshot = loadSnapshot(params);
  if (!snapshot) return null;
  const { root, pull, commit, input } = snapshot;
  const { baseSha, mergeSha } = input;
  const compare = `${root}/compare/${baseSha}...${mergeSha}`;
  const comparison = JSON.parse(github(compare));
  const files = comparison.files;
  if (!Array.isArray(files) || files.length >= 300)
    throw new Error("GitHub did not return the complete snapshot file list");
  const diff = github(compare, "application/vnd.github.diff");
  return {
    ...input,
    changedFiles: files.length,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    title: pull.title,
    body: pull.body ?? "",
    diff,
    diffStats: files.map(({ filename, additions, deletions }) => ({
      path: filename,
      additions,
      deletions,
    })),
    authorLogin: pull.user?.login,
    authorId: pull.user?.id,
    headBranch: pull.head.ref,
    authorName: commit.commit.author?.name,
    authorEmail: commit.commit.author?.email,
    committerNames: comparison.commits
      .flatMap((entry) => [entry.commit.author?.name, entry.commit.committer?.name])
      .filter(Boolean),
    committerEmails: comparison.commits
      .flatMap((entry) => [entry.commit.author?.email, entry.commit.committer?.email])
      .filter(Boolean),
    issues: linkedIssues(root, params.linkedIssues ?? issueNumbers(pull)),
  };
}

export async function qualityRunner({ model, provider, temperature, maxPrMicrousd } = {}) {
  const env = process.env;
  const chosenModel = model ?? env.POLVO_QUALITY_JUDGE_MODEL;
  const chosenProvider = provider ?? env.POLVO_QUALITY_JUDGE_PROVIDER;
  const cap = maxPrMicrousd ?? env.POLVO_QUALITY_MAX_PR_MICROUSD;
  if (cap !== undefined && (!/^\d+$/.test(String(cap)) || !Number.isSafeInteger(Number(cap)))) {
    throw new Error("The per-PR cost limit must be a whole number of micro-USD");
  }
  const degrees =
    temperature === "omit" ? null : temperature === undefined ? undefined : Number(temperature);
  if (
    degrees !== undefined &&
    degrees !== null &&
    (!Number.isFinite(degrees) || degrees < 0 || degrees > 2)
  ) {
    throw new Error("Temperature must be between 0 and 2 or omit");
  }
  const apiKey = env.OPENROUTER_API_KEY || env.POLVO_OPENROUTER_API_KEY || null;
  const { judgeQuality, DEFAULT_QUALITY_MODEL, DEFAULT_QUALITY_MAX_PR_MICROUSD } =
    await import("../packages/router/dist/index.js");
  const { canonicalRubricJson, PR_QUALITY_RUBRIC, rubricDimensionScoreSchema } =
    await import("../packages/shared/dist/index.js");
  const { prEvalSections } = await import("../packages/plugins/github/dist/index.js");
  const capMicrousd = cap === undefined ? DEFAULT_QUALITY_MAX_PR_MICROUSD : Number(cap);
  return (input, { swapOrder = false, spentMicrousd = 0 } = {}) => {
    const { sections, redact } = prEvalSections({
      repo: input.repo,
      number: input.prNumber,
      changedFiles: input.changedFiles,
      additions: input.additions,
      deletions: input.deletions,
      title: input.title,
      body: input.body,
      diff: input.diff,
      diffStats: input.diffStats,
      issues: input.issues,
      identities: [
        input.authorLogin,
        input.authorId,
        input.authorName,
        input.authorEmail,
        input.headBranch,
        ...(input.committerNames ?? []),
        ...(input.committerEmails ?? []),
      ],
    });
    return judgeQuality(
      {
        rubric: PR_QUALITY_RUBRIC,
        subject: {
          key: {
            source: "github",
            ref: `${input.repo}#${input.prNumber}`,
            version: input.mergeSha,
          },
          kind: PR_QUALITY_RUBRIC.subjectKind,
          sections,
          redact,
        },
      },
      {
        apiKey,
        baseUrl: env.OPENROUTER_BASE_URL || env.OPENROUTER_API_BASE,
        model: chosenModel,
        provider: chosenProvider,
        temperature:
          degrees ??
          (degrees === null || (chosenModel && chosenModel !== DEFAULT_QUALITY_MODEL)
            ? null
            : undefined),
        maxPrMicrousd: Math.max(0, capMicrousd - spentMicrousd),
        swapOrder,
        canonicalRubricJson,
        parseScore(value) {
          const parsed = rubricDimensionScoreSchema.safeParse(value);
          return parsed.success ? parsed.data : null;
        },
      },
    );
  };
}

async function uploadStatic(apiUrl, input, staticDelta, spaceId) {
  const url = new URL(apiUrl);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) {
    throw new Error("Use an HTTPS API URL or a loopback development endpoint");
  }
  const cookie = process.env.POLVO_QUALITY_API_COOKIE;
  if (!cookie || !spaceId)
    throw new Error("Static upload needs POLVO_QUALITY_API_COOKIE and --space");
  const headers = {
    "content-type": "application/json",
    origin: url.origin,
    cookie,
    "x-space-id": spaceId,
  };
  const route = `/api/quality/prs/${input.repo}/${input.prNumber}/static`;
  const response = await fetch(new URL(route, url), {
    method: "POST",
    headers,
    body: JSON.stringify({ baseSha: input.baseSha, mergeSha: input.mergeSha, staticDelta }),
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Static upload failed (HTTP ${response.status})`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: "string" },
      pr: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      upload: { type: "string" },
      space: { type: "string" },
      cwd: { type: "string" },
      model: { type: "string" },
      provider: { type: "string" },
      temperature: { type: "string" },
      "max-pr-microusd": { type: "string" },
    },
  });
  const params = { ...values, pr: Number(values.pr) };
  const input = values.upload !== undefined ? loadSnapshot(params)?.input : loadQualityInput(params);
  if (!input) {
    process.stdout.write(JSON.stringify({ state: "skipped", skipReason: "not_merged" }) + "\n");
    return;
  }
  const staticDelta =
    values.upload !== undefined || values.cwd
      ? await computeStaticDelta({ cwd: values.cwd, base: input.baseSha, head: input.mergeSha })
      : null;
  if (values.upload !== undefined) {
    await uploadStatic(values.upload, input, staticDelta, values.space);
    process.stdout.write(JSON.stringify({ staticDelta }) + "\n");
    return;
  }
  const run = await qualityRunner({ ...values, maxPrMicrousd: values["max-pr-microusd"] });
  process.stdout.write(JSON.stringify({ ...(await run(input)), staticDelta }) + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
