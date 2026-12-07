// The Work loop's goals (work loop first run design 2.1): the one rule that reads the goals out of
// `work-loop.md`, and the reader that maps a shared note (or its absence) to the five states.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import type { SpaceRef } from "@polvo/kernel";

import {
  WORK_GOAL_STATES,
  WORK_LOOP_NOTE,
  readNoteGoals,
  readWorkGoals,
} from "../../src/index.js";
import type { SharedNote } from "../../src/index.js";

/** The template's block as `references/settings-template.md` ships it (checked below). */
const TEMPLATE = [
  "---",
  "title: Work loop settings",
  "---",
  "# Work loop",
  "- Board: <owner>/<project number>   (Status: Backlog, Ready, In progress, In review, Done; fields Priority, Area)",
  "- Folders in scope: <workspace names>",
  "- Short-term goals (most important first):",
  "  1. <goal>. Done when: <what GitHub shows, e.g. milestone v0.3.0 has no open issues>",
  "  2. <goal>. Done when: <e.g. #152 closed>",
  "- Builds per round: 4",
  "- Specs per day: 3",
  "- Preferences: prefer finishing epics over starting new ones.",
  "",
].join("\n");

/** The template up to work loop v8, one Preferences line: owners' notes written from it stay. */
const TEMPLATE_V8 = TEMPLATE.replace(
  "- Builds per round: 4\n- Specs per day: 3\n- Preferences: prefer finishing epics over starting new ones.",
  "- Preferences: builds per round ≤ 4; specs per day 3; prefer finishing epics over starting new ones.",
);

const SETTINGS_TEMPLATE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../bundles/content/skills/work-loop/references/settings-template.md",
);

const filled = (goal1: string, goal2 = "  2. <goal>. Done when: <e.g. #152 closed>") =>
  TEMPLATE.replace("  1. <goal>. Done when: <what GitHub shows, e.g. milestone v0.3.0 has no open issues>", goal1).replace(
    "  2. <goal>. Done when: <e.g. #152 closed>",
    goal2,
  );

describe("readWorkGoals: the rule", () => {
  it("names the five states, in the frozen order", () => {
    expect(WORK_GOAL_STATES).toEqual(["set", "missing", "empty", "placeholder", "unreadable"]);
    expect(WORK_LOOP_NOTE).toBe("work-loop.md");
  });

  it("the fixture is the block the template ships, word for word", () => {
    const shipped = /```markdown\n([\s\S]*?)```/.exec(readFileSync(SETTINGS_TEMPLATE, "utf8"));
    expect(shipped?.[1]).toBe(TEMPLATE);
  });

  it.each<[string, string, ReturnType<typeof readWorkGoals>]>([
    ["the template as shipped", TEMPLATE, { state: "placeholder", goals: [] }],
    ["the v8 template, one Preferences line", TEMPLATE_V8, { state: "placeholder", goals: [] }],
    [
      "the v8 template with both goals filled",
      TEMPLATE_V8.replace("  1. <goal>. Done when: <what GitHub shows, e.g. milestone v0.3.0 has no open issues>", "  1. First. Done when: #1 closed").replace(
        "  2. <goal>. Done when: <e.g. #152 closed>",
        "  2. Second. Done when: #2 closed",
      ),
      { state: "set", goals: ["First. Done when: #1 closed", "Second. Done when: #2 closed"] },
    ],
    [
      "the template with goal 1 filled and goal 2 left",
      filled("  1. Ship v0.2.1. Done when: milestone v0.2.1 has no open issues"),
      { state: "set", goals: ["Ship v0.2.1. Done when: milestone v0.2.1 has no open issues"] },
    ],
    [
      "both goals filled, in order",
      filled("  1. First. Done when: #1 closed", "  2. Second. Done when: #2 closed"),
      { state: "set", goals: ["First. Done when: #1 closed", "Second. Done when: #2 closed"] },
    ],
    [
      "a `## Goals` heading, ended by the next heading",
      "# Work loop\n\n## Goals\n\n1) Ship it. Done when: #9 closed\n2. Then this\n\n## Notes\n3. not a goal\n",
      { state: "set", goals: ["Ship it. Done when: #9 closed", "Then this"] },
    ],
    ["front matter only", "---\ntitle: Work loop settings\n---\n", { state: "empty", goals: [] }],
    ["an empty note", "", { state: "empty", goals: [] }],
    ["a goals line with nothing under it", "- Short-term goals:\n- Preferences: builds per round 4\n", { state: "empty", goals: [] }],
    ["a title with goals in it, and no list", "# Goals and settings\n\nNothing here yet.\n", { state: "empty", goals: [] }],
    ["a goals header only inside a code block", "```\n## Goals\n1. fake\n```\n", { state: "empty", goals: [] }],
    [
      "front matter that names goals is not the header",
      "---\ngoals: 3\n---\n# Work loop\n- Board: polvera-org/1\n",
      { state: "empty", goals: [] },
    ],
    [
      "Windows line ends",
      "- Short-term goals:\r\n  1. One. Done when: #1 closed\r\n",
      { state: "set", goals: ["One. Done when: #1 closed"] },
    ],
  ])("%s", (_name, text, want) => {
    expect(readWorkGoals(text)).toEqual(want);
  });

  // Vero's probe table (review of 1b935b42): every way a real note writes its goals reads as set.
  // When in doubt, set: a false "none" quietly stops the owner's loop.
  it.each<[string, string, string[]]>([
    ["a bold label", "**Goals**\n1. Ship it. Done when: #9 closed\n", ["Ship it. Done when: #9 closed"]],
    ["a bold label with its colon inside", "**Goals:**\n1. Ship it\n", ["Ship it"]],
    ["a bold heading", "## **Goals**\n1. Ship it\n", ["Ship it"]],
    ["one word before: Sprint goals", "## Sprint goals\n1. Ship it\n", ["Ship it"]],
    ["one word before: Current goals", "## Current goals\n1. Ship it\n", ["Ship it"]],
    ["bullets under a heading", "## Goals\n- Ship it\n- Faster boot\n", ["Ship it", "Faster boot"]],
    ["task boxes under a heading", "## Goals\n- [ ] Ship it\n- [x] Faster boot\n", ["Ship it", "Faster boot"]],
    [
      "indented bullets under a bullet header",
      "- Short-term goals:\n  - Ship it\n  - Faster boot\n- Preferences: builds per round 4\n",
      ["Ship it", "Faster boot"],
    ],
    [
      "a title with goals in it before the bullet header",
      "# Goals and settings\n- Board: polvera-org/1\n- Short-term goals:\n  1. Ship it\n- Preferences: none\n",
      ["Ship it"],
    ],
    ["an autolink in a goal", "## Goals\n1. Docs live at <https://example.com/docs>\n", ["Docs live at <https://example.com/docs>"]],
    ["a type in a goal", "## Goals\n1. Parse returns Result<T> everywhere\n", ["Parse returns Result<T> everywhere"]],
    [
      "a comparison in a goal",
      "## Goals\n1. p95 < 200ms and uptime > 99.9%. Done when: #40 closed\n",
      ["p95 < 200ms and uptime > 99.9%. Done when: #40 closed"],
    ],
    [
      "numbered sub-steps under a goal are not goals",
      "## Goals\n1. Ship it\n   1. write the notes\n   2. tag it\n2. Faster boot\n   - measure first\n",
      ["Ship it", "Faster boot"],
    ],
    [
      "a lone label's list ends at the next bold label",
      "**Goals**\n1. Ship it\n\n**Preferences**\n- builds per round 4\n",
      ["Ship it"],
    ],
    [
      // Vero round 2: a numbered list at the bullet header's own indent goes on.
      "numbered goals at the margin under a bullet header",
      "- Short-term goals:\n1. Ship. Done when: #1\n2. Fix. Done when: #2\n- Preferences: x\n",
      ["Ship. Done when: #1", "Fix. Done when: #2"],
    ],
    ["a heading with words after goals", "## Goals for December\n1. Ship. Done when: #1\n", ["Ship. Done when: #1"]],
    ["a heading with words before goals", "## My sprint goals\n1. Ship. Done when: #1\n", ["Ship. Done when: #1"]],
    [
      "a heading whose list is a placeholder gives way to the next goals heading",
      "## Goals\n1. <goal>. Done when: <e.g. x>\n## Sprint goals\n1. Real. Done when: #3\n",
      ["Real. Done when: #3"],
    ],
    ["text at the margin inside a goal goes on", "## Goals\n1. Ship\nmore text at margin\n2. Fix\n", ["Ship", "Fix"]],
    [
      "a goals heading in a code block is an example, not the note's",
      "```\n## Goals\n1. fake\n```\n- Short-term goals:\n  1. Real\n",
      ["Real"],
    ],
    [
      "a header with no goals gives way to the next one",
      "## Goals\n\nSee below.\n\n- Short-term goals:\n  1. Ship it\n",
      ["Ship it"],
    ],
  ])("reads goals as set: %s", (_name, text, goals) => {
    expect(readWorkGoals(text)).toEqual({ state: "set", goals });
  });

  it("only the template's own placeholders are placeholders", () => {
    expect(readWorkGoals("## Goals\n1. <goal>. Done when: <e.g. #152 closed>\n").state).toBe("placeholder");
    expect(readWorkGoals("## Goals\n1. Ship. Done when: <what GitHub shows, e.g. #1 closed>\n").state).toBe(
      "placeholder",
    );
    expect(readWorkGoals("## Goals\n1. Ship <it>\n").state).toBe("set");
  });

  it("ends the section at the next top-level bullet: Preferences is never swallowed", () => {
    const text = [
      "- Short-term goals (most important first):",
      "  1. Real goal. Done when: #3 closed",
      "- Preferences: builds per round ≤ 4",
      "  2. After the section. Done when: #4 closed",
    ].join("\n");
    expect(readWorkGoals(text)).toEqual({ state: "set", goals: ["Real goal. Done when: #3 closed"] });
  });

  it("keeps at most 10 goals and cuts each at 300 characters", () => {
    const many = ["## Goals", ...Array.from({ length: 12 }, (_, n) => `${n + 1}. Goal ${n + 1}`)].join("\n");
    const got = readWorkGoals(many);
    expect(got.state).toBe("set");
    expect(got.goals).toHaveLength(10);
    expect(got.goals.at(-1)).toBe("Goal 10");
    const long = readWorkGoals(`## Goals\n1. ${"x".repeat(400)}\n`);
    expect(long.goals[0]).toHaveLength(300);
  });

  it("counts a goal without a done-when (saying it lacks one is the brief's job)", () => {
    expect(readWorkGoals("## Goals\n1. Make the app faster\n")).toEqual({
      state: "set",
      goals: ["Make the app faster"],
    });
  });
});

describe("readNoteGoals: the reader", () => {
  const space = { id: "s1" } as unknown as SpaceRef;
  const reading = (answer: SharedNote | Error) => {
    const asked: string[] = [];
    const read = (_s: SpaceRef, name: string): Promise<SharedNote> => {
      asked.push(name);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    };
    return { read, asked };
  };

  it("reads work-loop.md and gives its goals and last change", async () => {
    const { read, asked } = reading({ ok: true, text: "## Goals\n1. One\n", modifiedAt: "2026-12-01T10:00:00.000Z" });
    expect(await readNoteGoals(read, space)).toEqual({
      state: "set",
      goals: ["One"],
      modifiedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(asked).toEqual(["work-loop.md"]);
  });

  it("fails closed: not there is missing, a refusal or a thrown read is unreadable", async () => {
    expect(await readNoteGoals(reading({ ok: false, reason: "not_found" }).read, space)).toEqual({
      state: "missing",
      goals: [],
      modifiedAt: null,
    });
    expect(await readNoteGoals(reading({ ok: false, reason: "unreadable" }).read, space)).toEqual({
      state: "unreadable",
      goals: [],
      modifiedAt: null,
    });
    expect(await readNoteGoals(reading(new Error("EIO")).read, space)).toEqual({
      state: "unreadable",
      goals: [],
      modifiedAt: null,
    });
  });

  it("a placeholder note keeps its date but has no goals", async () => {
    const got = await readNoteGoals(reading({ ok: true, text: TEMPLATE, modifiedAt: null }).read, space);
    expect(got).toEqual({ state: "placeholder", goals: [], modifiedAt: null });
  });
});
