import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const DIMENSIONS = ["correctness_scope", "simplicity", "tests"];
const isLevel = (level) => Number.isInteger(level) && level >= 1 && level <= 4;

export function parseLabels(labels, snapshots) {
  if (!Array.isArray(labels)) throw new Error("Labels must be a JSON array");
  if (
    !Array.isArray(snapshots) ||
    !snapshots.length ||
    snapshots.some((snapshot) => typeof snapshot?.id !== "string" || !snapshot.id)
  ) {
    throw new Error("The calibration set needs snapshot IDs");
  }
  const expected = new Set(snapshots.map(({ id }) => id));
  if (expected.size !== snapshots.length) throw new Error("Duplicate calibration snapshot ID");
  const byId = new Map();
  for (const row of labels) {
    if (!row || !expected.has(row.id) || byId.has(row.id))
      throw new Error("Unexpected or duplicate calibration label");
    if (typeof row.note !== "string" || DIMENSIONS.some((dimension) => !isLevel(row[dimension]))) {
      throw new Error(`Incomplete calibration label for ${row.id}`);
    }
    byId.set(row.id, row);
  }
  if (byId.size !== expected.size) throw new Error("Each snapshot needs a signed-off label");
  return byId;
}

export function agreement(human, judge, swapped) {
  const n = human.length;
  if (
    !n ||
    judge.length !== n ||
    (swapped && swapped.length !== n) ||
    [...human, ...judge, ...(swapped ?? [])].some((level) => !isLevel(level))
  ) {
    throw new Error("Agreement needs equally sized, nonempty matrices of levels 1–4");
  }
  const confusion = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  let exact = 0;
  let withinOne = 0;
  let bias = 0;
  let distance = 0;
  let flips = 0;
  human.forEach((score, i) => {
    const difference = judge[i] - score;
    const absolute = Math.abs(difference);
    confusion[score - 1][judge[i] - 1]++;
    exact += Number(!difference);
    withinOne += Number(absolute <= 1);
    bias += difference;
    distance += absolute;
    if (swapped) flips += Number(swapped[i] !== judge[i]);
  });
  const rows = confusion.map((row) => row.reduce((sum, cell) => sum + cell, 0));
  const cols = rows.map((_, i) => confusion.reduce((sum, row) => sum + row[i], 0));
  let expected = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) expected += rows[i] * cols[j] * Math.abs(i - j);
  }
  return {
    kappa: expected ? (expected - n * distance) / expected : null,
    exactPct: (100 * exact) / n,
    withinOnePct: (100 * withinOne) / n,
    catastrophicMisses: n - withinOne,
    meanBias: bias / n,
    confusion,
    flipRate: swapped ? flips / n : null,
  };
}

function reportOf(set, labels, results, swapped) {
  return Object.fromEntries(
    DIMENSIONS.map((name) => {
      const human = set.map(({ id }) => labels.get(id)[name]);
      const judge = results.map((result) => result.scores.dimensions[name]?.level);
      const swap = swapped?.map((result) => result.scores.dimensions[name]?.level);
      if ([...judge, ...(swap ?? [])].some((score) => !isLevel(score))) {
        return [name, { passed: false, reason: "Missing judge scores" }];
      }
      const metrics = agreement(human, judge, swap);
      const preFixLevels = [
        ...new Set(judge.filter((_, index) => set[index].kind === "pre_fix")),
      ].sort();
      const passed =
        metrics.kappa !== null &&
        metrics.kappa >= 0.65 &&
        metrics.withinOnePct >= 95 &&
        metrics.catastrophicMisses === 0 &&
        metrics.flipRate !== null &&
        metrics.flipRate < 0.15 &&
        preFixLevels.includes(1) &&
        preFixLevels.includes(2);
      return [name, { ...metrics, preFixLevels, passed }];
    }),
  );
}

async function main() {
  if (process.env.CI) throw new Error("Calibration is a manual paid run");
  const { values } = parseArgs({
    options: {
      set: {
        type: "string",
        default: fileURLToPath(new URL("fixtures/quality-calibration-set.json", import.meta.url)),
      },
      labels: {
        type: "string",
        default: fileURLToPath(
          new URL("fixtures/quality-calibration-labels.json", import.meta.url),
        ),
      },
      "swap-order": { type: "boolean" },
      model: { type: "string" },
      provider: { type: "string" },
      temperature: { type: "string" },
      "max-pr-microusd": { type: "string" },
    },
  });
  if (!values["swap-order"]) throw new Error("Calibration requires --swap-order");
  const set = JSON.parse(readFileSync(values.set, "utf8"));
  const labels = parseLabels(JSON.parse(readFileSync(values.labels, "utf8")), set);
  if (!process.env.OPENROUTER_API_KEY && !process.env.POLVO_OPENROUTER_API_KEY)
    throw new Error("An OpenRouter key is required");
  const { loadQualityInput, qualityRunner } = await import("./pr-quality-judge.mjs");
  const run = await qualityRunner({ ...values, maxPrMicrousd: values["max-pr-microusd"] });
  const inputs = set.map(loadQualityInput);
  const results = [];
  const swapped = [];
  for (const input of inputs) {
    const result = await run(input);
    results.push(result);
    swapped.push(await run(input, { swapOrder: true, spentMicrousd: result.costMicrousd }));
  }
  const metrics = reportOf(set, labels, results, swapped);
  const { model, provider, rubricSha256, rubricVersion } = results[0];
  const costMicrousd = [...results, ...swapped].reduce(
    (sum, result) => sum + result.costMicrousd,
    0,
  );
  const report = {
    model,
    provider,
    rubricSha256,
    rubricVersion,
    costMicrousd,
    metrics,
    samples: set.map(({ id }, i) => ({ id, result: results[i], swapped: swapped[i] })),
    passed: Object.values(metrics).every((dimension) => dimension.passed),
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
