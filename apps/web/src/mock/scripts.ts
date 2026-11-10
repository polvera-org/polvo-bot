import type { DiffFile, RunEvent, RunEventBody } from "@polvo/shared";

import type { Step } from "./player";

/**
 * Scripted runs. Four shapes, picked from the prompt so a demo can steer them:
 *
 * - `approval`: asks before a risky command (approve / install / deploy / push / run).
 * - `delegation`: hands part of the work to a teammate (delegate / ask / research).
 * - `diff`: edits files in the workspace and ends with a diff (fix / change / edit / write /
 *   refactor / add / update). Needs a workspace; falls back to `default` without one.
 * - `default`: a plain streamed answer.
 *
 * Pacing: text in 30-60ms chunks, tools 400-1200ms, from a seeded generator so a given run id
 * always plays the same.
 */
export type ScriptKind = "default" | "approval" | "delegation" | "diff";

export function pickScript(
  prompt: string,
  opts: { hasWorkspace: boolean; hasDelegate: boolean },
): ScriptKind {
  const p = prompt.toLowerCase();
  if (/\b(approve|install|deploy|push|run)\b/.test(p)) return "approval";
  if (opts.hasDelegate && /\b(delegate|ask|research)\b/.test(p)) return "delegation";
  if (opts.hasWorkspace && /\b(fix|change|edit|write|refactor|add|update)\b/.test(p)) return "diff";
  return "default";
}

export interface ScriptInput {
  kind: ScriptKind;
  prompt: string;
  /** Seeds the timing generator (the run id). */
  seed: string;
  /** Fresh ids for messages, tool calls, approvals, delegations. */
  id: () => string;
  agentName: string;
  workspaceName?: string | null;
  delegate?: { agentId: string; name: string; childSessionId: string | null } | null;
}

export interface Script {
  steps: Step[];
  /** For `diff`: the files the run leaves changed (stored as the session diff). */
  diffFiles?: DiffFile[];
}

/** Mulberry32 over a string hash: small, deterministic. */
export function rng(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quote(prompt: string, max = 60): string {
  const one = prompt.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

class Builder {
  readonly steps: Step[] = [];
  private readonly r: () => number;
  constructor(
    seed: string,
    private readonly id: () => string,
  ) {
    this.r = rng(seed);
  }
  between(lo: number, hi: number): number {
    return Math.round(lo + this.r() * (hi - lo));
  }
  push(body: RunEventBody, delay = 0, into: Step[] = this.steps): void {
    into.push({ delay, body });
  }
  /** A message streamed in 2-4 word chunks. */
  text(text: string, into: Step[] = this.steps, firstDelay = 250): void {
    const messageId = this.id();
    const words = text.split(/(?<=\s)/);
    let first = true;
    for (let i = 0; i < words.length;) {
      const n = this.between(2, 4);
      const chunk = words.slice(i, i + n).join("");
      i += n;
      this.push(
        { type: "text.delta", messageId, text: chunk },
        first ? firstDelay : this.between(30, 60),
        into,
      );
      first = false;
    }
    this.push({ type: "text.done", messageId }, 40, into);
  }
  tool(
    name: string,
    input: unknown,
    output: unknown,
    progress: string[] = [],
    into: Step[] = this.steps,
  ): void {
    const toolCallId = this.id();
    const started = this.between(150, 350);
    this.push({ type: "tool.started", toolCallId, name, input }, started, into);
    let total = 0;
    for (const message of progress) {
      const d = this.between(400, 900);
      total += d;
      this.push({ type: "tool.progress", toolCallId, message }, d, into);
    }
    const d = this.between(400, 1200);
    total += d;
    this.push(
      { type: "tool.finished", toolCallId, name, ok: true, output, durationMs: total },
      d,
      into,
    );
  }
  usage(inputTokens: number, outputTokens: number, into: Step[] = this.steps): void {
    const costUsd = Math.round((inputTokens * 3 + outputTokens * 15) / 10_000) / 100;
    this.push({ type: "usage", inputTokens, outputTokens, costUsd }, 80, into);
  }
  end(into: Step[] = this.steps): void {
    this.push({ type: "run.status", status: "succeeded" }, 60, into);
  }
}

export function buildScript(input: ScriptInput): Script {
  const b = new Builder(input.seed, input.id);
  b.push({ type: "run.status", status: "running" }, 120);
  const ask = quote(input.prompt);

  switch (input.kind) {
    case "approval": {
      const command = /deploy/i.test(input.prompt)
        ? "pnpm run deploy:preview"
        : /push/i.test(input.prompt)
          ? "git push origin HEAD"
          : "pnpm install";
      b.text(`On it. I'll check the project state first, then run \`${command}\`.`);
      b.tool("read_file", { path: "package.json" }, { lines: 42 });
      b.text("That command reaches outside the workspace, so I need your go-ahead.");
      const approvalId = input.id();
      const approve: Step[] = [];
      const deny: Step[] = [];
      b.tool(
        "bash",
        { command },
        { exitCode: 0 },
        ["Resolving packages", "Running", "Done"],
        approve,
      );
      b.text(`Done. \`${command}\` finished cleanly. Anything else for "${ask}"?`, approve);
      b.usage(5_200, 640, approve);
      b.end(approve);
      b.text("Understood, I left it alone. Nothing was run.", deny);
      b.usage(3_900, 120, deny);
      b.end(deny);
      b.steps.push({
        delay: b.between(300, 600),
        body: {
          type: "approval.requested",
          approvalId,
          action: "Run a command",
          summary: `${input.agentName} wants to run \`${command}\`.`,
          details: [
            { label: "Command", value: command },
            { label: "Workspace", value: input.workspaceName ?? "scratch" },
          ],
        },
        branch: { approve, deny },
      });
      return { steps: b.steps };
    }

    case "delegation": {
      const d = input.delegate;
      if (!d) return buildScript({ ...input, kind: "default" });
      const delegationId = input.id();
      b.text(`Good question. ${d.name} is better placed for the digging, so I'll ask them.`);
      b.push(
        {
          type: "delegation.started",
          delegationId,
          toAgentId: d.agentId,
          prompt: `Find two or three solid sources on: ${ask}`,
          childSessionId: d.childSessionId,
        },
        b.between(300, 500),
      );
      b.push(
        {
          type: "delegation.finished",
          delegationId,
          ok: true,
          summary: "Three sources found, two agree; one is older and less reliable.",
        },
        b.between(2600, 3400),
      );
      b.text(
        `${d.name} came back with three sources. Two of them agree, and the third is older, so ` +
          "I'd lean on the first two. Want me to turn this into an outline?",
      );
      b.usage(8_400, 910);
      b.end();
      return { steps: b.steps };
    }

    case "diff": {
      const files: DiffFile[] = [
        {
          path: "src/lib/dates.ts",
          status: "modified",
          additions: 6,
          deletions: 2,
          patch: [
            "@@ -12,8 +12,12 @@ export function formatDay(iso: string): string {",
            "-  const d = new Date(iso);",
            "-  return d.toLocaleDateString();",
            "+  const d = new Date(iso);",
            '+  if (Number.isNaN(d.getTime())) return "";',
            "+  return d.toLocaleDateString(undefined, {",
            '+    day: "numeric",',
            '+    month: "short",',
            "+  });",
            " }",
          ].join("\n"),
        },
        {
          path: "src/lib/dates.test.ts",
          status: "added",
          additions: 9,
          deletions: 0,
          patch: [
            "@@ -0,0 +1,9 @@",
            '+import { describe, expect, it } from "vitest";',
            '+import { formatDay } from "./dates";',
            "+",
            '+describe("formatDay", () => {',
            '+  it("returns empty for a bad date", () => {',
            '+    expect(formatDay("nope")).toBe("");',
            "+  });",
            "+});",
            "+",
          ].join("\n"),
        },
      ];
      b.text(`Sure. Let me look at the code before changing anything for "${ask}".`);
      b.tool("search", { query: "formatDay" }, { matches: 3 });
      b.tool("read_file", { path: "src/lib/dates.ts" }, { lines: 38 });
      b.tool("edit_file", { path: "src/lib/dates.ts" }, { applied: true }, ["Applying 1 edit"]);
      b.tool("write_file", { path: "src/lib/dates.test.ts" }, { created: true });
      b.tool("bash", { command: "pnpm test" }, { exitCode: 0, passed: 24 }, [
        "Running 24 tests",
        "24 passed",
      ]);
      b.push(
        {
          type: "diff.summary",
          files: files.map(({ patch: _p, ...f }) => f),
          additions: files.reduce((n, f) => n + f.additions, 0),
          deletions: files.reduce((n, f) => n + f.deletions, 0),
        },
        200,
      );
      b.text(
        'Done: invalid dates now render empty instead of "Invalid Date", with a test. ' +
          "Review the diff, then commit or discard.",
      );
      b.usage(12_300, 1_480);
      b.end();
      return { steps: b.steps, diffFiles: files };
    }

    default: {
      b.text(
        `Here's my take on "${ask}".\n\n` +
          "1. Start with the smallest version that proves the idea.\n" +
          "2. Write down what would make it a failure, before you start.\n" +
          "3. Check back in a week and keep only what earned its place.\n\n" +
          "Want me to go deeper on any of these?",
      );
      b.usage(2_100, 260);
      b.end();
      return { steps: b.steps };
    }
  }
}

/**
 * A run that keeps going for a long while (about 25 minutes at pace 1): a tool step every 30 to
 * 50 seconds, then a summary. The fixtures seed one of these already under way, so the chat list
 * has an agent that is visibly working. `played` is how many leading steps count as done.
 */
export function buildLongScript(input: Pick<ScriptInput, "seed" | "id" | "prompt">): {
  steps: Step[];
  played: number;
} {
  const b = new Builder(input.seed, input.id);
  b.push({ type: "run.status", status: "running" }, 120);
  b.text(`On it. "${quote(input.prompt)}" needs a careful pass, so this will take a while.`);
  b.tool("search", { query: "agent tooling changelog" }, { matches: 14 });
  b.tool("read_file", { path: "notes/sources.md" }, { lines: 86 });
  const played = b.steps.length;
  const sources = [
    "harness release notes",
    "the model provider changelogs",
    "three maintainer posts",
    "open issues tagged breaking",
    "the last two weekly digests",
    "benchmarks posted this week",
  ];
  for (const [i, what] of sources.entries()) {
    const toolCallId = input.id();
    b.push(
      { type: "tool.started", toolCallId, name: "search", input: { query: what } },
      b.between(30_000, 50_000),
    );
    b.push(
      { type: "tool.progress", toolCallId, message: `Reading ${what}` },
      b.between(40_000, 70_000),
    );
    b.push(
      {
        type: "tool.finished",
        toolCallId,
        name: "search",
        ok: true,
        output: { kept: 2 + (i % 3) },
        durationMs: 60_000,
      },
      b.between(50_000, 90_000),
    );
    if (i === 2)
      b.text("Half way. Two claims disagree between sources; I am checking which holds.");
  }
  b.text(
    "Done. Five changes matter this week, two of them breaking. I kept the sources next to each " +
      "claim and marked the one I could not confirm. Want it as a digest or as raw notes?",
    b.steps,
    30_000,
  );
  b.usage(41_800, 3_260);
  b.end();
  return { steps: b.steps, played };
}

/**
 * Play a script instantly into a finished event list (fixtures: past sessions). Approvals take
 * `decision`; the pause and resume statuses are included, as the live player would emit them.
 */
export function materialize(
  runId: string,
  steps: Step[],
  decision: "approve" | "deny" = "approve",
): RunEvent[] {
  const out: RunEvent[] = [];
  const push = (body: RunEventBody) => out.push({ runId, seq: out.length + 1, ...body });
  const walk = (list: Step[]) => {
    for (const s of list) {
      push(s.body);
      if (s.branch && s.body.type === "approval.requested") {
        push({ type: "run.status", status: "awaiting_approval" });
        push({ type: "approval.resolved", approvalId: s.body.approvalId, decision });
        push({ type: "run.status", status: "running" });
        walk(s.branch[decision]);
      }
    }
  };
  walk(steps);
  return out;
}
