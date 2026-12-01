import type { RunEvent, StepKind } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { activityOf, applyRunEvent, newRunView, noticeWords } from "../src/routes/chat/run";
import { legacyKind, stepWords } from "../src/routes/chat/steps";

/** What a program calls its tools, and what the owner reads instead. */

const harness = (name: string, arg: string, input: Record<string, unknown> = {}) =>
  stepWords({ name, origin: "harness", summary: arg ? `${name} ${arg}` : name, input });

describe("a step in plain words", () => {
  it("names a skill by its title", () => {
    expect(harness("Skill", "build-a-page", { skill: "build-a-page" })).toBe(
      "Using its skill: Build a page",
    );
    // Nothing but the raw line to go on: still words.
    expect(harness("Skill", "fact-check")).toBe("Using its skill: Fact check");
  });

  it("says what is being written or read, by file name", () => {
    expect(
      harness("Write", "site/src/pages/Home.tsx", { file_path: "site/src/pages/Home.tsx" }),
    ).toBe("Writing Home.tsx");
    expect(harness("Edit", "site/theme.css", { file_path: "/work/site/theme.css" })).toBe(
      "Writing theme.css",
    );
    expect(harness("Read", "brief.md", { file_path: "brief.md" })).toBe("Reading brief.md");
    expect(harness("Read", ".polvo/memory/notes.md", { file_path: ".polvo/memory/notes.md" })).toBe(
      "Reading its notes",
    );
    expect(
      harness("Read", "x", { file_path: "/home/a/.claude/skills/build-a-page/SKILL.md" }),
    ).toBe("Reading its skill: Build a page");
  });

  it("says what a command is for, never the command", () => {
    expect(harness("Bash", "polvo-site build", { command: "cd site && polvo-site build" })).toBe(
      "Building the site",
    );
    expect(harness("Bash", "polvo-site new", { command: "polvo-site new --name bakery" })).toBe(
      "Starting the site",
    );
    expect(harness("Bash", "pnpm test", { command: "pnpm test" })).toBe("Running the tests");
    // The program's own sentence about an unknown command beats the command.
    expect(
      harness("Bash", "python tally.py", {
        command: "python tally.py",
        description: "count the words in each chapter.",
      }),
    ).toBe("Count the words in each chapter");
    expect(harness("Bash", "./x.sh", { command: "./x.sh" })).toBe("Running a command");
  });

  it("covers looking, searching and the web", () => {
    expect(harness("Glob", "**/*.md", { pattern: "**/*.md" })).toBe("Looking through the files");
    expect(harness("Grep", "formatDay", { pattern: "formatDay" })).toBe(
      "Searching the files for “formatDay”",
    );
    expect(harness("WebFetch", "x", { url: "https://www.example.com/a/b" })).toBe(
      "Reading example.com",
    );
    expect(harness("WebSearch", "x", { query: "opening hours" })).toBe(
      "Searching the web for “opening hours”",
    );
    expect(harness("TodoWrite", "")).toBe("Planning the steps");
  });

  it("uses polvo's own words for polvo's tools, and a tool's title otherwise", () => {
    expect(stepWords({ name: "page_deploy", origin: "app", summary: "Deploy page" })).toBe(
      "Deploying the page",
    );
    expect(
      stepWords({ name: "mcp__polvo__page_publish", origin: "harness", summary: "page_publish" }),
    ).toBe("Asking to put the page live");
    expect(stepWords({ name: "slack_post", origin: "app", summary: "Post a message" })).toBe(
      "Post a message",
    );
    expect(stepWords({ name: "slack_post", origin: "app", summary: "slack_post" })).toBe(
      "Slack post",
    );
  });

  it("leaves a line someone already wrote in words alone", () => {
    expect(
      stepWords({
        name: "read_file",
        origin: "harness",
        summary: "Reading the brief",
        input: { path: "brief.md" },
      }),
    ).toBe("Reading the brief");
  });

  it("is what the working line shows, with the raw call kept for the details", () => {
    const ev = (seq: number, body: Record<string, unknown>) =>
      ({ runId: "r", seq, at: "2026-01-01T10:00:00.000Z", ...body }) as RunEvent;
    const view = [
      ev(1, { type: "run.status", status: "running" }),
      ev(2, {
        type: "tool.started",
        toolCallId: "t",
        name: "Bash",
        origin: "harness",
        summary: "Bash polvo-site build",
        input: { command: "polvo-site build" },
      }),
    ].reduce(applyRunEvent, newRunView("r"));
    expect(activityOf(view)?.label).toBe("Building the site");
    expect(view.steps[0]).toMatchObject({ name: "Bash", input: { command: "polvo-site build" } });
  });
});

describe("a step the server gave a kind", () => {
  const kinded = (
    kind: StepKind,
    name: string,
    input: Record<string, unknown> = {},
    summary = name,
    origin: "harness" | "app" = "harness",
  ) => stepWords({ name, origin, summary, input, kind });

  it("says what a command is for, whatever the program calls its terminal", () => {
    expect(kinded("terminal", "Terminal", { command: "pnpm test" })).toBe("Running the tests");
    // The program's title is the raw command: still words.
    expect(kinded("terminal", "Terminal", { command: "git status --short" }, "`git status --short`")).toBe(
      "Checking what changed",
    );
    expect(
      kinded("terminal", "shell", { command: "python tally.py", description: "count the words." }),
    ).toBe("Count the words");
    // Before the command arrives.
    expect(kinded("terminal", "Terminal")).toBe("Running a command");
  });

  it("names the file of an edit or a read, and its notes and skills", () => {
    expect(kinded("edit", "apply_patch", { file_path: "site/theme.css" }, "Edit theme")).toBe(
      "Writing theme.css",
    );
    expect(kinded("edit", "Edit", { path: ".polvo/memory/notes.md" })).toBe("Writing in its notes");
    expect(kinded("edit", "Edit")).toBe("Writing a file");
    expect(kinded("read", "Read File", { file_path: "docs/brief.md" }, "Read docs/brief.md")).toBe(
      "Reading brief.md",
    );
    expect(kinded("read", "Read", { file_path: ".polvo/memory/notes.md" })).toBe(
      "Reading its notes",
    );
    expect(
      kinded("read", "Read", { file_path: "/home/a/.claude/skills/build-a-page/SKILL.md" }),
    ).toBe("Reading its skill: Build a page");
    expect(kinded("read", "Read")).toBe("Reading a file");
  });

  it("covers searching, the web and skills", () => {
    expect(kinded("search", "Find", { pattern: "formatDay" })).toBe(
      "Searching the files for “formatDay”",
    );
    expect(kinded("search", "Glob", { pattern: "**/*.md" })).toBe("Looking through the files");
    expect(kinded("search", "Find")).toBe("Looking through the files");
    expect(kinded("web", "Fetch", { url: "https://www.example.com/a" })).toBe("Reading example.com");
    expect(kinded("web", "Search", { query: "opening hours" })).toBe(
      "Searching the web for “opening hours”",
    );
    expect(kinded("web", "WebSearch")).toBe("Searching the web");
    expect(kinded("web", "Fetch")).toBe("Reading a web page");
    expect(kinded("skill", "Skill", { skill: "build-a-page" })).toBe("Using its skill: Build a page");
    expect(kinded("skill", "Skill")).toBe("Using a skill");
  });

  it("keeps polvo's words for an app tool, and the name switch for anything else", () => {
    expect(kinded("app", "mcp__polvo__page_deploy", {}, "page_deploy")).toBe("Deploying the page");
    expect(kinded("app", "slack_post", {}, "Post a message", "app")).toBe("Post a message");
    expect(kinded("app", "slack_post", {}, "slack_post", "app")).toBe("Slack post");
    expect(kinded("other", "TodoWrite")).toBe("Planning the steps");
    expect(kinded("other", "Task", { description: "find the footer." })).toBe("Find the footer");
    expect(kinded("other", "think")).toBe("Think");
  });

  it("without a kind, a step named Terminal reads as it always did", () => {
    expect(stepWords({ name: "Terminal", origin: "harness", summary: "Terminal", input: {} })).toBe(
      "Terminal",
    );
  });
});

describe("the kind of a step stored before kinds", () => {
  it("comes from its name", () => {
    const cases: [string, "harness" | "app", StepKind][] = [
      ["Bash", "harness", "terminal"],
      ["BashOutput", "harness", "terminal"],
      ["KillBash", "harness", "terminal"],
      ["shell", "harness", "terminal"],
      ["execute", "harness", "terminal"],
      ["Terminal", "harness", "terminal"],
      ["Edit", "harness", "edit"],
      ["MultiEdit", "harness", "edit"],
      ["Write", "harness", "edit"],
      ["NotebookEdit", "harness", "edit"],
      ["edit", "harness", "edit"],
      ["Read", "harness", "read"],
      ["Glob", "harness", "search"],
      ["Grep", "harness", "search"],
      ["LS", "harness", "search"],
      ["search", "harness", "search"],
      ["WebFetch", "harness", "web"],
      ["WebSearch", "harness", "web"],
      ["fetch", "harness", "web"],
      ["Skill", "harness", "skill"],
      ["mcp__polvo__page_deploy", "harness", "app"],
      ["page_deploy", "app", "app"],
      ["Bash", "app", "app"],
      ["TodoWrite", "harness", "other"],
      ["read_file", "harness", "other"],
      ["", "harness", "other"],
    ];
    for (const [name, origin, kind] of cases) expect([name, legacyKind(name, origin)]).toEqual([name, kind]);
  });
});

describe("where it works", () => {
  it("says nothing about an agent working in its own folder", () => {
    expect(noticeWords("workspace", "Working in a scratch folder, with no workspace.")).toBeNull();
    const view = applyRunEvent(newRunView("r"), {
      runId: "r",
      seq: 1,
      at: "2026-01-01T10:00:00.000Z",
      type: "notice",
      code: "workspace",
      message: "Working in a scratch folder, with no workspace.",
    });
    expect(view.parts).toHaveLength(0);
    expect(view.lastSeq).toBe(1);
  });

  it("names a folder the owner gave it, without the branch", () => {
    expect(noticeWords("workspace", "Working in book on branch polvo/session-12.")).toBe(
      "Working in book.",
    );
  });

  it("passes every other notice through", () => {
    expect(noticeWords("budget_warning", "Most of this month's budget is spent.")).toBe(
      "Most of this month's budget is spent.",
    );
  });
});
