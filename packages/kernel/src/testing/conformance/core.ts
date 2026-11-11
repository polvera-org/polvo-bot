// Conformance suites are lists of named checks, so they run under any test runner:
//
//   for (const c of harnessConformance(make, fixtures)) it(c.name, c.run);
//
// or, outside a runner, `await runConformance(cases)`.
import { errorMessage } from "../../errors.js";

export interface ConformanceCase {
  name: string;
  run(): Promise<void>;
  /** A test-runner timeout for a slow case (the leak check). Absent: the runner's default. */
  timeoutMs?: number;
}

export class ConformanceError extends Error {
  readonly failures: { name: string; error: unknown }[];
  constructor(failures: { name: string; error: unknown }[]) {
    super(
      `${failures.length} conformance check${failures.length === 1 ? "" : "s"} failed:\n` +
        failures.map((f) => `- ${f.name}: ${errorMessage(f.error)}`).join("\n"),
    );
    this.name = "ConformanceError";
    this.failures = failures;
  }
}

/** Runs every case in order. Throws one `ConformanceError` naming all that failed. */
export async function runConformance(cases: ConformanceCase[]): Promise<{ passed: string[] }> {
  const passed: string[] = [];
  const failures: { name: string; error: unknown }[] = [];
  for (const c of cases) {
    try {
      await c.run();
      passed.push(c.name);
    } catch (error) {
      failures.push({ name: c.name, error });
    }
  }
  if (failures.length) throw new ConformanceError(failures);
  return { passed };
}

/** Registers each case with a test runner's `it` (or `test`). */
export function registerConformance(
  cases: ConformanceCase[],
  it: (name: string, fn: () => Promise<void>, timeoutMs?: number) => unknown,
): void {
  for (const c of cases) it(c.name, () => c.run(), c.timeoutMs);
}

/** A case whose `run` always answers with a promise, also when the check throws synchronously. */
export const check = (
  name: string,
  run: () => Promise<void>,
  timeoutMs?: number,
): ConformanceCase => ({
  name,
  run: async () => {
    await run();
  },
  ...(timeoutMs !== undefined ? { timeoutMs } : {}),
});

/** Waits until `ready()` holds. False at the timeout. */
export async function until(
  ready: () => boolean,
  timeoutMs = 2000,
  everyMs = 10,
): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return true;
}
