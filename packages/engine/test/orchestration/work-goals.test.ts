// The Work loop's goals (work loop first run design 2.1): the one rule that reads the goals out of
// `work-loop.md`, and the reader that maps a shared note (or its absence) to the five states.
import { describe, expect, it } from "vitest";
import type { SpaceRef } from "@polvo/kernel";

import {
  WORK_GOAL_STATES,
  WORK_LOOP_NOTE,
  readNoteGoals,
  readWorkGoals,
} from "../../src/index.js";
import type { SharedNote } from "../../src/index.js";

/** The template's block as `references/settings-template.md` ships it. */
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
  "- Preferences: builds per round ≤ 4; specs per day 3; prefer finishing epics over starting new ones.",
  "",
].join("\n");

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

  it.each<[string, string, ReturnType<typeof readWorkGoals>]>([
    ["the template as shipped", TEMPLATE, { state: "placeholder", goals: [] }],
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
    ["a goals line with no numbered lines", "- Short-term goals:\n  - a bullet, not a goal\n", { state: "empty", goals: [] }],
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
