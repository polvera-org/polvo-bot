import type {
  DiffFile,
  EndReason,
  FinalReport,
  ReportFile,
  RunEvent,
  RunEventBody,
  RunState,
  StepKind,
  ToolDiff,
  ToolOutput,
} from "@polvo/shared";

import type { Step } from "./player";

/**
 * Scripted runs. The prompt picks the scenario, so every state of the thread can be reached by
 * typing a normal message (the table is in `mock/README.md`, "Scripted runs"):
 *
 * - `default`: a short streamed answer.
 * - `long`: a long streamed answer with headings, a list, code, a table and a link.
 * - `steps`: work with many steps and a few remarks in between.
 * - `approval`: asks before a command that reaches outside. `expire`: the same, but the card
 *   expires after 20 seconds.
 * - `diff`: edits files and ends with changes to keep or discard. Needs a workspace.
 * - `page`: builds a page that can be previewed and published.
 * - `delegation`: hands part of the work to another agent. Needs someone to ask.
 * - `budget`: stops at the spending limit. `failure`: stops on an error.
 * - `restart`: the app restarts mid-command (a deploy): the engine's restart notice, the open
 *   step closed, the run ended with reason `shutdown`.
 * - `compact`: the conversation is tidied up half way and carries on.
 * - `image`: answers with a picture.
 * - `screenshot`: takes a screenshot of its work and reads it: the chat shows the picture.
 *   `screenshots`: reads five in a row, shown as one grid.
 * - `computer`: works without asking; an allowed command is a step.
 * - `tools`: calls as a harness over ACP reports them: a kind on each, a command that arrives after
 *   its call started, an allowed command named by its call, diffs, output and exit codes.
 *
 * Pacing: text in 30-60ms chunks, tools 400-1200ms, from a seeded generator so a given run id
 * always plays the same.
 */
export const SCRIPT_KINDS = [
  "default",
  "long",
  "steps",
  "approval",
  "expire",
  "diff",
  "page",
  "delegation",
  "budget",
  "failure",
  "restart",
  "compact",
  "image",
  "screenshot",
  "screenshots",
  "computer",
  "tools",
] as const;
export type ScriptKind = (typeof SCRIPT_KINDS)[number];

/** Words that pick a scenario, checked top to bottom. The first match wins. */
export const SCRIPT_TRIGGERS: { kind: ScriptKind; words: string[]; needs?: string }[] = [
  { kind: "expire", words: ["expire", "expires", "timeout"] },
  { kind: "budget", words: ["budget", "expensive", "limit"] },
  { kind: "failure", words: ["fail", "crash", "break"] },
  { kind: "restart", words: ["restart", "reboot"] },
  { kind: "compact", words: ["compact", "tidy", "summarise", "summarize"] },
  { kind: "page", words: ["page", "site", "website", "landing"] },
  { kind: "long", words: ["long", "essay", "explain", "detail"] },
  { kind: "steps", words: ["steps", "investigate", "audit", "thorough"] },
  { kind: "tools", words: ["tools", "terminal"] },
  { kind: "screenshot", words: ["screenshot"] },
  { kind: "screenshots", words: ["screenshots"] },
  { kind: "image", words: ["image", "picture", "sketch", "chart", "draw"] },
  { kind: "computer", words: ["computer", "unattended", "shell"] },
  { kind: "approval", words: ["approve", "install", "deploy", "push", "run"] },
  { kind: "delegation", words: ["delegate", "ask", "research"], needs: "an agent it may ask" },
  {
    kind: "diff",
    words: ["fix", "change", "edit", "write", "refactor", "add", "update"],
    needs: "a workspace",
  },
];

export function pickScript(
  prompt: string,
  opts: { hasWorkspace: boolean; hasDelegate: boolean },
): ScriptKind {
  const p = prompt.toLowerCase();
  for (const t of SCRIPT_TRIGGERS) {
    if (t.kind === "delegation" && !opts.hasDelegate) continue;
    if (t.kind === "diff" && !opts.hasWorkspace) continue;
    if (new RegExp(`\\b(${t.words.join("|")})\\b`).test(p)) return t.kind;
  }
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
  delegate?: {
    agentId: string;
    name: string;
    childSessionId: string;
    childRunId: string;
  } | null;
  /** `page`: the page this run builds (the caller stores it). */
  page?: { name: string; title: string; version: number; previewUrl: string } | null;
  /** `budget`: the per-task limit the run stops at, in dollars. */
  limitUsd?: number;
  /** A canned answer, for fixtures: one message, said in one go. */
  reply?: string;
  /** The agent's harness is on a subscription: its cost is an API-equivalent figure, not spent. */
  subscription?: boolean;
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

interface ToolOpts {
  input?: unknown;
  progress?: string[];
  /** What came of it, in plain words. */
  result?: string;
  /** Set to fail the call with this message. */
  error?: string;
  origin?: "harness" | "app";
  /** What kind of work it is, as the server says it. Absent: a run stored before kinds. */
  kind?: StepKind;
  /** The program's own line at start; `summary` comes later, with the input (`late`). */
  title?: string;
  /** The input arrives after the call started, in a `tool.updated`, as over ACP. */
  late?: boolean;
  /** The host allowed the call without asking: this notice, naming the call, after its start. */
  allowed?: string;
  diff?: ToolDiff[];
  output?: ToolOutput;
}

interface FinishOpts {
  summary: string;
  files?: ReportFile[];
  state?: RunState;
  endReason?: EndReason;
  error?: string;
  tokens?: [input: number, output: number];
}

class Builder {
  readonly steps: Step[] = [];
  private readonly r: () => number;
  private turns = 0;
  private elapsed = 0;
  constructor(
    seed: string,
    private readonly id: () => string,
    private readonly subscription = false,
  ) {
    this.r = rng(seed);
  }
  between(lo: number, hi: number): number {
    return Math.round(lo + this.r() * (hi - lo));
  }
  push(body: RunEventBody, delay = 0, into: Step[] = this.steps): void {
    into.push({ delay, body });
    this.elapsed += delay;
  }
  /** A message streamed in 2-4 word chunks. */
  text(text: string, into: Step[] = this.steps, firstDelay = 250): void {
    const messageId = this.id();
    this.turns += 1;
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
  /** A message said in one go (fixtures: history has no need to dribble). */
  say(text: string, into: Step[] = this.steps): void {
    const messageId = this.id();
    this.turns += 1;
    this.push({ type: "text.delta", messageId, text }, this.between(1500, 9000), into);
    this.push({ type: "text.done", messageId }, 0, into);
  }
  /** One tool call. `summary` is what the owner reads: "Reading the brief". */
  tool(name: string, summary: string, o: ToolOpts = {}, into: Step[] = this.steps): void {
    const toolCallId = this.id();
    const started = this.between(150, 350);
    const said = o.late ? {} : o.input !== undefined ? { input: o.input } : {};
    this.push(
      {
        type: "tool.started",
        toolCallId,
        name,
        origin: o.origin ?? "harness",
        summary: o.late ? (o.title ?? name) : summary,
        ...said,
        ...(o.kind ? { kind: o.kind } : {}),
        ...(o.diff ? { diff: o.diff } : {}),
      },
      started,
      into,
    );
    let total = 0;
    if (o.late) {
      const d = this.between(100, 300);
      total += d;
      this.push(
        {
          type: "tool.updated",
          toolCallId,
          summary,
          ...(o.input !== undefined ? { input: o.input } : {}),
        },
        d,
        into,
      );
    }
    if (o.allowed !== undefined)
      this.push(
        { type: "notice", code: "auto_approved", message: o.allowed, toolCallId },
        40,
        into,
      );
    for (const message of o.progress ?? []) {
      const d = this.between(400, 900);
      total += d;
      this.push({ type: "tool.progress", toolCallId, message }, d, into);
    }
    const d = this.between(400, 1200);
    total += d;
    this.push(
      {
        type: "tool.finished",
        toolCallId,
        name,
        ok: o.error === undefined,
        ...(o.result !== undefined ? { summary: o.result } : {}),
        ...(o.error !== undefined ? { error: o.error } : {}),
        ...(o.output ? { output: o.output } : {}),
        durationMs: total,
      },
      d,
      into,
    );
  }
  usage(inputTokens: number, outputTokens: number, into: Step[] = this.steps): number {
    const work = inputTokens * 3 + outputTokens * 15;
    // A subscription run spends nothing on its own work; the figure is what the API would charge.
    const costMicrousd = this.subscription ? 0 : work;
    this.push(
      {
        type: "usage",
        turns: this.turns,
        costMicrousd,
        estimated: this.subscription,
        ...(this.subscription ? { apiEquivalentMicrousd: work } : {}),
        inputTokens,
        outputTokens,
        contextTokens: Math.round(inputTokens * 1.6),
        contextLimitTokens: 200_000,
      },
      80,
      into,
    );
    return costMicrousd;
  }
  /** Usage, the final report, then the terminal status: how every run ends. */
  finish(o: FinishOpts, into: Step[] = this.steps): void {
    const [inTok, outTok] = o.tokens ?? [2_400, 320];
    const costMicrousd = this.usage(inTok, outTok, into);
    const state = o.state ?? "succeeded";
    const files = o.files ?? [];
    const report: FinalReport = {
      state,
      endReason: o.endReason ?? null,
      summary: o.summary,
      files,
      additions: files.reduce((n, f) => n + f.additions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
      costMicrousd,
      estimated: false,
      turns: this.turns,
      durationMs: this.elapsed,
    };
    this.push({ type: "report", report }, 40, into);
    this.push(
      {
        type: "run.status",
        status: state,
        ...(o.endReason ? { endReason: o.endReason } : {}),
        ...(o.error ? { error: o.error } : {}),
      },
      60,
      into,
    );
  }
}

const LONG_ANSWER = (ask: string) =>
  `Here is the longer version of "${ask}". Skim the headings first; the detail is there when you want it.

## The short answer

Start small, write down what would make it a failure, and look again in a week. Most plans go wrong at the second step, so that is the one worth slowing down for.

## How I would go about it

1. **Name the smallest version.** One page, one reader, one thing it should make them do.
2. **Decide what failure looks like** before you start. "Nobody finishes page two" is a useful failure. "It could be better" is not.
3. **Ship it to three people**, not thirty. Three will tell you the same thing thirty would.
4. **Keep a list of what you cut.** Half of it comes back later, and you will be glad it was written down.

> A draft that exists beats a plan that is perfect. You can edit a draft.

## What it costs

| Step | Time | Who |
| --- | --- | --- |
| Smallest version | 2 hours | you |
| First three readers | 2 days | them |
| Second pass | 1 hour | you and me |

## If you want to check my working

I counted reading time the usual way:

\`\`\`ts
export function readingMinutes(words: number, wordsPerMinute = 220): number {
  return Math.max(1, Math.round(words / wordsPerMinute));
}
\`\`\`

So a 900 word piece is a four minute read, which is about where people stop reading on a phone.

## Where I am unsure

- I assumed the reader is new to the subject. If they are not, cut the first section.
- The two day wait is a guess. Some readers answer in an hour, some never do.

There is a good plain-language checklist at [plainlanguage.gov](https://www.plainlanguage.gov/guidelines/) if you want a second opinion. Want me to turn step one into a first draft?`;

/** A small flat drawing, inline, so the mock needs no file server. Fixture content, not UI. */
const SKETCH =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
<rect width="640" height="360" fill="#f5ebd3"/>
<g fill="none" stroke="#0b1c3d" stroke-width="4" stroke-linecap="round" stroke-linejoin="round">
<path d="M70 300h500M70 300V60"/>
<path d="M90 260l90-40 90 20 90-90 90-30 90-50"/>
</g>
<g fill="#0b4a9e"><circle cx="180" cy="220" r="8"/><circle cx="270" cy="240" r="8"/><circle cx="360" cy="150" r="8"/><circle cx="450" cy="120" r="8"/><circle cx="540" cy="70" r="8"/></g>
<text x="90" y="46" font-family="Georgia, serif" font-size="22" fill="#0b1c3d">Readers who finish, by issue</text>
</svg>`,
  );

/**
 * Where the scripted agent saves its screenshots (the mock draws each one: `mock/pictures.ts`).
 * The first is the one a single screenshot reads.
 */
export const SCREENSHOTS = [
  "/work/mavu-app/screenshots/history-desktop-light.png",
  "/work/mavu-app/screenshots/history-desktop-dark.png",
  "/work/mavu-app/screenshots/history-phone-light.png",
  "/work/mavu-app/screenshots/history-phone-dark.png",
  "/work/mavu-app/screenshots/history-tablet-light.png",
];

const DIFF_FILES: DiffFile[] = [
  {
    path: "src/lib/dates.ts",
    status: "modified",
    additions: 6,
    deletions: 2,
    hidden: false,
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
    hidden: false,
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
  {
    path: ".env.local",
    status: "modified",
    additions: 1,
    deletions: 0,
    hidden: true,
    patch: "",
  },
];

export function buildScript(input: ScriptInput): Script {
  const b = new Builder(input.seed, input.id, input.subscription ?? false);
  b.push({ type: "run.status", status: "running" }, 120);
  const ask = quote(input.prompt);
  const where = input.workspaceName ?? "the scratch folder";

  if (input.reply !== undefined) {
    b.say(input.reply);
    b.finish({ summary: quote(input.reply, 120) });
    return { steps: b.steps };
  }

  switch (input.kind) {
    case "approval":
    case "expire": {
      const command = /deploy/i.test(input.prompt)
        ? "pnpm run deploy:preview"
        : /push/i.test(input.prompt)
          ? "git push origin HEAD"
          : "pnpm install";
      b.text(`On it. I'll check the project first, then run \`${command}\`.`);
      b.tool("read_file", "Reading package.json", {
        input: { path: "package.json" },
        result: "42 lines",
      });
      b.text(
        input.kind === "expire"
          ? "That command reaches outside the folder I work in, so I need your OK. I can only wait 20 seconds for this one."
          : "That command reaches outside the folder I work in, so I need your OK.",
      );
      const approvalId = input.id();
      const approve: Step[] = [];
      const deny: Step[] = [];
      b.tool(
        "bash",
        `Running ${command}`,
        {
          input: { command },
          progress: ["Resolving packages", "Running", "Finishing up"],
          result: "Finished without errors",
        },
        approve,
      );
      b.text(`Done. \`${command}\` finished cleanly. Anything else for "${ask}"?`, approve);
      b.finish({ summary: `Ran ${command}.`, tokens: [5_200, 640] }, approve);
      b.text("Understood, I left it alone. Nothing was run.", deny);
      b.finish({ summary: "Nothing was run.", tokens: [3_900, 120] }, deny);
      b.steps.push({
        delay: b.between(300, 600),
        body: {
          type: "approval.requested",
          approvalId,
          action: "Run a command",
          summary: `${input.agentName} wants to run a command that reaches outside its folder.`,
          details: [
            { label: "Command", value: command },
            { label: "Where", value: where },
          ],
          // The player stamps the real time when the card is shown.
          expiresAt: "",
        },
        branch: { approve, deny },
        ...(input.kind === "expire" ? { expiresInMs: 20_000 } : {}),
      });
      return { steps: b.steps };
    }

    case "delegation": {
      const d = input.delegate;
      if (!d) return buildScript({ ...input, kind: "default" });
      const delegationId = input.id();
      // "impossible" in the message: the helper fails (`helperFails`).
      const fails = helperFails(input.prompt);
      b.text(`Good question. ${d.name} is better placed for the digging, so I'll ask them.`);
      b.push(
        {
          type: "delegation.started",
          delegationId,
          toAgentId: d.agentId,
          childSessionId: d.childSessionId,
          childRunId: d.childRunId,
          task: `Find two or three solid sources on: ${ask}`,
        },
        b.between(300, 500),
      );
      // Long enough for the helper's own run (`buildHelperScript`) to play its steps first.
      b.push(
        fails
          ? {
              type: "delegation.finished",
              delegationId,
              state: "failed",
              summary: "Couldn't reach the publisher's site.",
              costMicrousd: 4_200,
            }
          : {
              type: "delegation.finished",
              delegationId,
              state: "succeeded",
              summary: "Three sources found. Two agree; one is older and less reliable.",
              costMicrousd: 11_100,
            },
        b.between(5600, 6400),
      );
      if (fails) {
        b.text(
          `${d.name} couldn't reach the publisher's site, so I have no sources yet. Want me to ` +
            "try another way?",
        );
        b.finish({ summary: `${d.name} couldn't finish.`, tokens: [6_100, 420] });
        return { steps: b.steps };
      }
      b.text(
        `${d.name} came back with three sources. Two of them agree, and the third is older, so ` +
          "I'd lean on the first two. Want me to turn this into an outline?",
      );
      b.finish({ summary: `Asked ${d.name} for sources.`, tokens: [8_400, 910] });
      return { steps: b.steps };
    }

    case "diff": {
      b.text(`Sure. Let me look at the code before changing anything for "${ask}".`);
      b.tool("search", "Looking for formatDay", {
        input: { query: "formatDay" },
        result: "3 places",
      });
      b.tool("read_file", "Reading src/lib/dates.ts", {
        input: { path: "src/lib/dates.ts" },
        result: "38 lines",
      });
      b.tool("edit_file", "Editing src/lib/dates.ts", {
        input: { path: "src/lib/dates.ts" },
        progress: ["Applying 1 edit"],
        result: "1 edit",
      });
      b.tool("write_file", "Writing a test", {
        input: { path: "src/lib/dates.test.ts" },
        result: "New file",
      });
      b.tool("bash", "Running the tests", {
        input: { command: "pnpm test" },
        progress: ["Running 24 tests", "24 passed"],
        result: "24 tests passed",
      });
      b.text(
        'Done: dates that can\'t be read now show nothing instead of "Invalid Date", and there ' +
          "is a test for it. Have a look at the changes, then keep or discard them.",
      );
      b.finish({
        summary: "Bad dates now show nothing, with a test for it.",
        files: DIFF_FILES.map(({ patch: _p, ...f }) => f),
        tokens: [12_300, 1_480],
      });
      return { steps: b.steps, diffFiles: DIFF_FILES };
    }

    case "page": {
      const page = input.page;
      if (!page) return buildScript({ ...input, kind: "default" });
      b.text(`A page it is. I'll draft it from what we have and build a preview.`);
      b.tool("read_file", "Reading the brief", {
        input: { path: "brief.md" },
        result: "A page and a half",
      });
      b.tool("write_file", "Writing the page", {
        input: { path: `pages/${page.name}/index.html` },
        progress: ["Laying out the sections", "Writing the copy"],
        result: "4 sections",
      });
      b.tool("bash", "Building the preview", {
        input: { command: `pnpm build --filter ${page.name}` },
        progress: ["Bundling", "Checking links and contrast"],
        result: "6 files, 212 KB",
      });
      b.tool("page_publish", "Saving it as a draft", {
        origin: "app",
        input: { page: page.name },
        result: `Version ${page.version}`,
      });
      b.push({
        type: "card",
        card: {
          kind: "page",
          pageName: page.name,
          version: page.version,
          previewUrl: page.previewUrl,
        },
      });
      b.text(
        `Here it is: **${page.title}**. It is a draft, so only you can see it. Open the preview, ` +
          "and publish it when it reads right. Tell me what to change and I'll build it again.",
      );
      b.finish({ summary: `Built the page "${page.title}".`, tokens: [14_800, 2_100] });
      return { steps: b.steps };
    }

    case "long": {
      b.text(LONG_ANSWER(ask));
      b.finish({ summary: "A longer answer with a plan.", tokens: [3_100, 1_240] });
      return { steps: b.steps };
    }

    case "steps": {
      b.text(`This one needs a careful pass. I'll go through it piece by piece.`);
      b.tool("read_file", "Reading the brief", { input: { path: "brief.md" }, result: "2 pages" });
      b.tool("search", "Looking for earlier drafts", {
        input: { query: "draft" },
        result: "5 files",
      });
      for (const n of [1, 2, 3])
        b.tool("read_file", `Reading draft ${n} of 3`, {
          input: { path: `drafts/v${n}.md` },
          result: `${180 + n * 40} lines`,
        });
      b.text("The second draft is the strongest. I'll check its claims next.");
      b.tool("web_search", "Checking two claims online", {
        origin: "app",
        input: { query: "reading speed on phones study" },
        progress: ["Reading 4 results", "Comparing the numbers"],
        result: "Both hold",
      });
      b.tool("read_file", "Reading the style notes", {
        input: { path: "notes/style.md" },
        result: "31 lines",
      });
      for (const [i, part] of ["the opening", "the middle", "the ending"].entries())
        b.tool("edit_file", `Editing ${part}`, {
          input: { path: "drafts/v2.md", part: i + 1 },
          progress: [`Tightening ${part}`],
          result: `${2 + i} edits`,
        });
      b.tool("bash", "Counting words", {
        input: { command: "wc -w drafts/v2.md" },
        result: "912 words",
      });
      b.tool("bash", "Checking the links", {
        input: { command: "pnpm check:links drafts/v2.md" },
        progress: ["7 links"],
        result: "All 7 open",
      });
      b.tool("read_file", "Reading it once more, start to end", {
        input: { path: "drafts/v2.md" },
        result: "912 words",
      });
      b.text(
        "Done. I kept the second draft, tightened all three parts and checked the two claims " +
          "that carried the argument; both hold. It is 912 words now, about a four minute read. " +
          "The one thing I'd still question is the title.",
      );
      b.finish({ summary: "Tightened the second draft and checked its claims.", tokens: [38_400, 2_900] });
      return { steps: b.steps };
    }

    case "budget": {
      const limit = input.limitUsd ?? 2;
      const money = `$${limit.toFixed(2)}`;
      b.text("This is a big one. I'll start with the largest files.");
      b.tool("search", "Listing what there is to read", {
        input: { query: "*" },
        result: "214 files",
      });
      b.tool("read_file", "Reading the first batch of 40", {
        input: { batch: 1 },
        progress: ["10 of 40", "25 of 40"],
        result: "40 files",
      });
      b.usage(310_000, 4_200);
      b.push(
        {
          type: "notice",
          code: "budget_warning",
          message: `This task has used most of its ${money} limit.`,
        },
        200,
      );
      b.tool("read_file", "Reading the second batch of 40", {
        input: { batch: 2 },
        progress: ["12 of 40"],
        result: "40 files",
      });
      b.text("I got through 80 of 214 files before reaching the spending limit for one task.");
      b.finish({
        summary: `Stopped at the ${money} limit for one task, 80 of 214 files in.`,
        state: "capped",
        endReason: "budget",
        tokens: [Math.round((limit * 1_000_000) / 3), 0],
      });
      return { steps: b.steps };
    }

    case "failure": {
      b.text("Let me try that.");
      b.tool("read_file", "Reading the brief", { input: { path: "brief.md" }, result: "2 pages" });
      b.tool("web_search", "Looking it up online", {
        origin: "app",
        input: { query: ask },
        progress: ["Waiting for the search service"],
        error: "The search service did not answer (tried twice).",
      });
      b.push({ type: "error", message: "The search service did not answer." }, 120);
      b.finish({
        summary: "Couldn't reach the search service.",
        state: "failed",
        endReason: "error",
        error: "The search service did not answer, so I could not look this up.",
        tokens: [4_100, 90],
      });
      return { steps: b.steps };
    }

    case "restart": {
      // What the engine writes when the app stops during a run (`EngineRuns.shutdown`).
      b.text("Let me run the tests first.");
      const toolCallId = input.id();
      b.push({
        type: "tool.started",
        toolCallId,
        name: "Bash",
        origin: "harness",
        summary: "Running the tests",
        input: { command: "pnpm test" },
      });
      b.push({ type: "tool.progress", toolCallId, message: "12 of 40 files" }, 700);
      b.push(
        {
          type: "notice",
          code: "restart",
          message:
            "The app restarted while this run was active. Files in the working folder are kept.",
        },
        900,
      );
      b.push(
        {
          type: "tool.finished",
          toolCallId,
          name: "Bash",
          ok: false,
          error: "The run ended before this call finished.",
        },
        20,
      );
      b.finish({
        summary: "Let me run the tests first.",
        state: "cancelled",
        endReason: "shutdown",
        tokens: [3_200, 60],
      });
      return { steps: b.steps };
    }

    case "compact": {
      b.text("We have covered a lot here. Let me pull the threads together.");
      b.tool("read_file", "Reading back over our notes", {
        input: { path: "notes/thread.md" },
        result: "A long way back",
      });
      b.push({ type: "context.compacted", trigger: "auto", preTokens: 168_000, postTokens: 31_200 }, 900);
      b.text(
        "I tidied up the earlier part of our conversation to make room; I kept the decisions and " +
          `dropped the back-and-forth. On "${ask}": we agreed on the short version first, the ` +
          "long one after three readers have seen it.",
      );
      b.finish({ summary: "Summarised where we are.", tokens: [21_000, 700] });
      return { steps: b.steps };
    }

    case "image": {
      b.text("Here is a quick sketch of it.");
      b.tool("write_file", "Drawing the chart", {
        input: { path: "sketches/readers.svg" },
        result: "1 drawing",
      });
      b.push({
        type: "card",
        card: {
          kind: "image",
          url: SKETCH,
          alt: "A line chart: readers who finish, rising across five issues",
          width: 640,
          height: 360,
        },
      });
      b.text("The jump at issue three is where the pages got shorter. Tap it to see it larger.");
      b.finish({ summary: "Drew a chart of readers who finish.", tokens: [3_300, 420] });
      return { steps: b.steps };
    }

    case "screenshot":
    case "screenshots": {
      const shots = input.kind === "screenshot" ? SCREENSHOTS.slice(0, 1) : SCREENSHOTS;
      b.text(
        input.kind === "screenshot"
          ? "I'll open the history screen and take a screenshot."
          : "I'll take a screenshot at each size, in light and dark.",
      );
      b.tool("Bash", "Bash agent-browser screenshot", {
        kind: "terminal",
        input: {
          command: `agent-browser open http://localhost:4410/history && ${shots
            .map((p) => `agent-browser screenshot ${p}`)
            .join(" && ")}`,
          description: "Take screenshots of the history screen",
        },
        result: shots.length === 1 ? "1 screenshot" : `${shots.length} screenshots`,
      });
      // Read one after another, with nothing said between them: the chat draws them as one grid.
      for (const path of shots)
        b.tool("Read", `Read ${path}`, { kind: "read", input: { file_path: path }, result: "1 picture" });
      b.text(
        input.kind === "screenshot"
          ? "The dates read \"3 Dec\" now, and a missing date leaves the cell empty."
          : "It holds at every size. On the phone the date sits under the title, and dark mode keeps the dates readable.",
      );
      b.finish({ summary: "Checked the history screen in screenshots.", tokens: [6_400, 380] });
      return { steps: b.steps };
    }

    case "computer": {
      // What the engine says at the start of a run that works without asking, in its words. The
      // chat keeps these out of the answer: they are behind "About this run".
      b.push(
        {
          type: "notice",
          code: "autonomy",
          message:
            "Working on its own computer: a shell, the internet over https, git and gh, without asking. It commits and pushes its own branch; it never merges. polvo's spending limits still apply.",
        },
        40,
      );
      b.push(
        {
          type: "notice",
          code: "autonomy",
          message:
            "Codex works without asking: it can read and copy this space's Codex sign-in, and this space's Antigravity sign-in too.",
        },
        20,
      );
      b.text("I'll check that GitHub is signed in, then look at what changed.");
      // Allowed by the host, and no tool call reports it: it shows as a step of its own.
      b.push(
        {
          type: "notice",
          code: "auto_approved",
          message: `Run a command: ${input.agentName} wants to run: gh auth status`,
        },
        300,
      );
      // Allowed by the host, and the program reports the call too: one step, not two.
      b.push(
        {
          type: "notice",
          code: "auto_approved",
          message: `Run a command: ${input.agentName} wants to run: git status --short`,
        },
        200,
      );
      b.tool("Bash", "Bash git status --short", {
        input: { command: "git status --short" },
        result: "2 files changed",
      });
      b.text(
        "GitHub is signed in and two files changed since the last commit. Nothing was pushed.",
      );
      b.finish({ summary: "Checked the sign-in and what changed.", tokens: [4_800, 310] });
      return { steps: b.steps };
    }

    case "tools": {
      // As Claude over ACP reports its calls: a title at start ("Terminal"), the input after.
      const test = "pnpm --filter web test -- dates && pnpm --filter web typecheck";
      b.text("I'll find the date code, fix it and run the checks.");
      // Five calls with no words between them: the list folds into one line once it is over.
      b.tool("Read", "Read package.json", {
        kind: "read",
        input: { file_path: "package.json" },
        result: "58 lines",
      });
      b.tool("Glob", "Glob src/**/*.ts", {
        kind: "search",
        input: { pattern: "src/**/*.ts" },
        result: "24 files",
      });
      b.tool("Read", "Read src/lib/dates.ts", {
        kind: "read",
        late: true,
        title: "Read File",
        input: { file_path: "src/lib/dates.ts" },
        result: "38 lines",
      });
      b.tool("Grep", "grep formatDay", {
        kind: "search",
        input: { pattern: "formatDay", path: "src" },
        result: "3 files",
      });
      b.tool("Edit", "Edit src/lib/dates.ts", {
        kind: "edit",
        input: { file_path: "src/lib/dates.ts" },
        diff: [
          {
            path: "src/lib/dates.ts",
            startLine: 10,
            oldText: [
              "",
              "export function formatDay(iso: string): string {",
              "  const d = new Date(iso);",
              "  return d.toLocaleDateString();",
              "}",
            ].join("\n"),
            newText: [
              "",
              "export function formatDay(iso: string): string {",
              "  const d = new Date(iso);",
              '  if (Number.isNaN(d.getTime())) return "";',
              '  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });',
              "}",
            ].join("\n"),
          },
          { path: ".env.local", omitted: "sensitive" },
        ],
        result: "2 files",
      });
      b.text("Now the checks.");
      b.tool("Terminal", `\`${test}\``, {
        kind: "terminal",
        late: true,
        title: "Terminal",
        input: { command: test, description: "Run the date tests and the typecheck" },
        allowed: `Run a command: ${input.agentName} wants to run: ${test}`,
        progress: ["Running 24 tests"],
        result: "24 tests passed",
        output: {
          text: [
            " ✓ test/dates.test.ts (6 tests) 14ms",
            " ✓ test/footer.test.tsx (18 tests) 212ms",
            "",
            " Test Files  2 passed (2)",
            "      Tests  24 passed (24)",
            "",
            "> web@ typecheck /work/apps/web",
            "> tsc --noEmit",
          ].join("\n"),
          truncated: true,
          exitCode: 0,
        },
      });
      b.tool("Terminal", "`pnpm lint`", {
        kind: "terminal",
        late: true,
        title: "Terminal",
        input: { command: "pnpm lint" },
        error: "Exited with code 1",
        output: {
          text: [
            "src/footer.tsx",
            "  8:10  error  'formatDate' is defined but never used  no-unused-vars",
            "",
            "✖ 1 problem (1 error, 0 warnings)",
          ].join("\n"),
          truncated: false,
          exitCode: 1,
        },
      });
      b.tool("WebFetch", "Fetch MDN toLocaleDateString", {
        kind: "web",
        input: {
          url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/toLocaleDateString",
        },
        result: "1 page",
      });
      b.text(
        'Bad dates now show nothing instead of "Invalid Date", and the tests pass. Lint found one ' +
          "thing to tidy, which I left for you to see.",
      );
      b.finish({
        summary: "Fixed bad dates; the tests pass, lint has one finding.",
        tokens: [9_800, 1_120],
      });
      return { steps: b.steps };
    }

    case "default": {
      b.text(
        `Here's my take on "${ask}".\n\n` +
          "1. Start with the smallest version that proves the idea.\n" +
          "2. Write down what would make it a failure, before you start.\n" +
          "3. Check back in a week and keep only what earned its place.\n\n" +
          "Want me to go deeper on any of these?",
      );
      b.finish({ summary: "Three steps to start small.", tokens: [2_100, 260] });
      return { steps: b.steps };
    }
  }
}

/** A delegation whose helper fails: the message says "impossible". */
export const helperFails = (prompt: string): boolean => /\bimpossible\b/i.test(prompt);

/**
 * A helper's run, handed a task by another agent: a few steps a second or so apart (so the row that
 * stands for it shows its last action changing), then a short report. `fails`: its last step
 * fails and the run ends failed.
 */
export function buildHelperScript(
  input: Pick<ScriptInput, "seed" | "id" | "prompt"> & { fails?: boolean },
): Step[] {
  const b = new Builder(input.seed, input.id);
  b.push({ type: "run.status", status: "running" }, 120);
  b.tool("search", "Looking for sources", {
    input: { query: quote(input.prompt) },
    progress: ["Reading 9 results"],
    result: "9 places",
  });
  b.tool("read_file", "Reading my list of sources", {
    input: { path: "notes/sources.md" },
    progress: ["Checking the dates"],
    result: "86 lines",
  });
  if (input.fails) {
    b.tool("web_fetch", "Reading the publisher's site", {
      origin: "app",
      input: { url: "https://example.com/sources" },
      progress: ["Waiting for the site"],
      error: "The site did not answer (tried twice).",
    });
    b.push({ type: "error", message: "The site did not answer." }, 120);
    b.finish({
      summary: "Couldn't reach the publisher's site.",
      state: "failed",
      endReason: "error",
      error: "The site did not answer, so I could not check the sources.",
      tokens: [3_100, 80],
    });
    return b.steps;
  }
  b.tool("web_fetch", "Comparing what they say", {
    origin: "app",
    input: { url: "https://example.com/sources" },
    progress: ["Reading the first two", "Checking the third"],
    result: "Two agree",
  });
  b.text("Three sources found. Two agree; one is older and less reliable.");
  b.finish({ summary: "Three sources found. Two agree; one is older and less reliable." });
  return b.steps;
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
  b.tool("search", "Looking for changelogs", {
    input: { query: "agent tooling changelog" },
    result: "14 places",
  });
  b.tool("read_file", "Reading my list of sources", {
    input: { path: "notes/sources.md" },
    result: "86 lines",
  });
  const played = b.steps.length;
  const sources = [
    "the release notes",
    "the model provider changelogs",
    "three maintainer posts",
    "open issues tagged breaking",
    "the last two weekly digests",
    "benchmarks posted this week",
  ];
  for (const [i, what] of sources.entries()) {
    const toolCallId = input.id();
    b.push(
      {
        type: "tool.started",
        toolCallId,
        name: "web_search",
        origin: "app",
        summary: `Reading ${what}`,
        input: { query: what },
      },
      b.between(30_000, 50_000),
    );
    b.push(
      { type: "tool.progress", toolCallId, message: `Still reading ${what}` },
      b.between(40_000, 70_000),
    );
    b.push(
      {
        type: "tool.finished",
        toolCallId,
        name: "web_search",
        ok: true,
        summary: `Kept ${2 + (i % 3)}`,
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
  b.finish({ summary: "Five changes this week, two breaking.", tokens: [41_800, 3_260] });
  return { steps: b.steps, played };
}

/**
 * Play a script instantly into an event list (fixtures: past conversations), stamping each event
 * with the time it would have happened had the run started at `startAt`. Approvals take
 * `decision`, with the resolved event the live player would emit.
 */
export function materialize(
  runId: string,
  steps: Step[],
  opts: { startAt: string; decision?: "approve" | "deny"; firstSeq?: number } = {
    startAt: new Date().toISOString(),
  },
): RunEvent[] {
  const out: RunEvent[] = [];
  const decision = opts.decision ?? "approve";
  let clock = Date.parse(opts.startAt);
  let seq = opts.firstSeq ?? 1;
  const push = (body: RunEventBody) =>
    out.push({ runId, seq: seq++, at: new Date(clock).toISOString(), ...body });
  const walk = (list: Step[]) => {
    for (const s of list) {
      clock += s.delay;
      if (s.branch && s.body.type === "approval.requested") {
        push({ ...s.body, expiresAt: new Date(clock + 15 * 60_000).toISOString() });
        clock += 20_000;
        push({
          type: "approval.resolved",
          approvalId: s.body.approvalId,
          status: decision === "approve" ? "approved" : "denied",
          via: "app",
        });
        walk(s.branch[decision]);
      } else {
        push(s.body);
      }
    }
  };
  walk(steps);
  return out;
}
