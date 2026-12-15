// What a computer run is told (agent's computer design 7.1), and that a standard run is told
// exactly what it was before.
import { describe, expect, it } from "vitest";

import { COMPUTER_HIDDEN_TOOLS } from "../../src/computer/tools.js";
import { leadGuide } from "../../src/orchestration/guide.js";
import {
  BROWSER_LINE,
  COMPUTER_RUN_LINE,
  RUN_ENDS_LINE,
  STACK_LINE,
  computerLines,
  runContext,
  runInstructions,
} from "../../src/runs/instructions.js";

const base = {
  agent: { name: "Ada", slug: "ada", instructions: "Be brief." },
  ownerName: "Owner",
  session: { branch: "agent/fix-login", summary: null },
  workspace: { name: "polvo" },
  timezone: "UTC",
  now: new Date("2026-11-22T00:00:00Z"),
  hasTools: true,
  memoryDir: "/data/memory/ada",
  tools: ["search_web", "ask_web", "page_deploy"],
  carrySummary: false,
};

describe("a computer run's instructions", () => {
  it("say it is the agent's computer, with the spike's notes", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(text).toContain(computerLines({ repository: true }));
    expect(text).toContain("This is your computer.");
    expect(text).toContain("pnpm approve-builds");
    expect(text).toContain("/opt/polvo/agent/README.md");
    expect(text).toContain('on branch agent/fix-login');
  });

  it("say the run's commands stop when its turn ends: foreground only, no promise to report later", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(computerLines({ repository: true })).toContain(`\n- ${RUN_ENDS_LINE}\n`);
    expect(RUN_ENDS_LINE).toContain("Every shell command you start is stopped when your turn ends");
    expect(RUN_ENDS_LINE).toContain("in the foreground and wait for them");
    expect(text.split(RUN_ENDS_LINE)).toHaveLength(2); // once
  });

  it("say to close the browser when done, and that the run's end closes it anyway (#373)", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(computerLines({ repository: true })).toContain(`\n- ${BROWSER_LINE}\n`);
    expect(BROWSER_LINE).toContain("agent-browser close");
    expect(BROWSER_LINE).toContain("when this run ends");
    expect(text.split(BROWSER_LINE)).toHaveLength(2); // once
    expect(runInstructions({ ...base })).not.toContain("agent-browser");
  });

  // #678: gh stack is an extension the host's gh does not run, so the line says how to stack with
  // gh pr create --base and the stacks API, and the order: restack by merging, bottom-up merges.
  it("say how to stack dependent pull requests, only in a repository (#678)", () => {
    expect(computerLines({ repository: true })).toContain(`\n- ${STACK_LINE}\n`);
    expect(computerLines({ repository: false })).not.toContain("stack");
    expect(STACK_LINE).toContain("gh pr create --base");
    expect(STACK_LINE).toContain("gh api -X POST repos/{owner}/{repo}/stacks -F 'pull_requests[]=");
    expect(STACK_LINE).toContain("gh stack does not run here");
    expect(STACK_LINE).toMatch(/once its head is stable/);
    expect(STACK_LINE).toMatch(/never rebase/);
    expect(STACK_LINE).toMatch(/bottom up/);
  });

  // A lead's run gets the lead guide after its instructions (request.ts joins them): the line is
  // about shell commands only, so it cannot contradict "you are woken when children report".
  it.each([false, true])("leave a lead woken by its children (computer: %s)", (computer) => {
    const text = [runInstructions({ ...base, computer }), leadGuide({ computer, repository: true })].join("\n\n");
    expect(text).toContain(RUN_ENDS_LINE);
    expect(text).toContain("You are woken when they report.");
    expect(text).toContain("you are woken when children report");
    expect(text).not.toContain("Nothing wakes you");
    expect(text).not.toContain("never tell the owner something is running");
  });

  it("drop the lines that no longer hold: uncommitted changes, file tools only, no curl", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(text).not.toContain("Leave your changes uncommitted");
    expect(text).not.toContain("never with shell commands");
    expect(text).not.toContain("Do not use curl");
  });

  it("keep the memory, the owner-facing line and the app tools' lines", () => {
    const text = runInstructions({ ...base, computer: true });
    expect(text).toContain("Your memory is the folder /data/memory/ada/");
    expect(text).toContain("The owner uses this app, not a terminal");
    expect(text).toContain("mcp__polvo__wait");
  });

  it("extra folders: commit and push in each, never to the base", () => {
    const text = runInstructions({
      ...base,
      computer: true,
      extras: [{ name: "site", path: "/c/site", branch: "agent/site" }],
    });
    expect(text).toContain("push to a polvo/ branch");
    expect(text).not.toContain("leave changes uncommitted, do not push");
  });
});

describe("a standard run's instructions are as before", () => {
  it("with or without the flag set to false", () => {
    const before = runInstructions(base);
    expect(runInstructions({ ...base, computer: false })).toBe(before);
    expect(before).toContain("Leave your changes uncommitted");
    expect(before).toContain("never with shell commands");
    expect(before).toContain("Do not use curl");
    expect(before).not.toContain("This is your computer.");
    // A standard edit run has a shell too: its commands stop with the turn as well.
    expect(before).toContain(`approving.\n${RUN_ENDS_LINE}\n`);
  });
});

describe("a computer run's context", () => {
  // A chat can start with standard runs and go on with computer runs; the instructions of the
  // later runs say nothing about tools the history still shows, so the context, fresh on every
  // run, says it. Since #650 the proposal tools are gone from the app, so the line names none.
  it("says, on every run, that pull requests go out with git push and gh pr create", () => {
    const resumed = runContext({ ...base, computer: true, repository: true });
    expect(resumed).toContain(COMPUTER_RUN_LINE);
    expect(runContext({ ...base, carrySummary: true, computer: true, repository: true })).toContain(COMPUTER_RUN_LINE);
    expect(COMPUTER_RUN_LINE).toContain("git push and gh pr create (as a draft until the tests pass)");
    expect(COMPUTER_RUN_LINE).toContain("Never hand a pull request back to the owner");
  });

  it("names no tool: the proposal tools are gone for every run, not only this one", () => {
    const named = COMPUTER_RUN_LINE.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
    expect(named).toEqual([]);
    for (const name of COMPUTER_HIDDEN_TOOLS) expect(COMPUTER_RUN_LINE).not.toContain(name);
    expect(COMPUTER_RUN_LINE).toContain("gh pr create");
  });

  it("a standard run's context is as before", () => {
    const before = runContext(base);
    expect(runContext({ ...base, computer: false })).toBe(before);
    expect(before).not.toContain(COMPUTER_RUN_LINE);
  });

  it("the line is not in the instructions, which stay the same bytes on every run", () => {
    expect(runInstructions({ ...base, computer: true })).not.toContain(COMPUTER_RUN_LINE);
    expect(runInstructions(base)).not.toContain(COMPUTER_RUN_LINE);
  });
});

describe("the lead guide", () => {
  it("no lead is offered a proposal tool", () => {
    for (const computer of [false, true])
      for (const repository of [false, true]) {
        expect(leadGuide({ computer, repository })).not.toContain("propose_pull_request");
        expect(leadGuide({ computer, repository })).not.toContain("{{");
      }
  });

  // The guide follows the lead's run, like its instructions (#650): never "push" beside "do not push".
  it("a computer lead pushes and opens its pull request, as its instructions allow", () => {
    const text = [runInstructions({ ...base, computer: true }), leadGuide({ computer: true, repository: true })].join("\n\n");
    expect(text).toContain("You set up your own pull request: push your branch and open it with git and gh.");
    expect(text).toContain("if its run can, it opens its own pull request; otherwise its work stays on its branch for the owner.");
    expect(text).not.toContain("Do not push");
  });

  it("a lead without a computer does not push, as its instructions say", () => {
    const text = [runInstructions(base), leadGuide({ computer: false, repository: true })].join("\n\n");
    expect(text).toContain("Leave your changes uncommitted");
    expect(text).toContain("Do not push or open a pull request: your work stays on your branch");
    expect(text).not.toContain("You set up your own pull request");
    expect(text).not.toContain("git and gh");
  });
});

// A run with no repository (a scratch folder) is told nothing about a checkout, a branch, pushing
// or a pull request of its own (#650): its instructions, its context and its lead guide agree.
describe("a run in a scratch folder", () => {
  const scratch = { ...base, workspace: null, session: { branch: null, summary: null } };
  const own = /git checkout|your branch|this branch|push your|git push|gh pr create|what you pushed|before you push/i;

  it.each([false, true])("is told of no checkout, branch or push of its own (computer: %s)", (computer) => {
    const text = [
      runInstructions({ ...scratch, computer }),
      runContext({ ...scratch, computer }),
      leadGuide({ computer, repository: false }),
    ].join("\n\n");
    expect(text).toContain("You are working in a scratch folder that is not a git repository.");
    expect(text).not.toMatch(own);
    expect(text).not.toMatch(/Do not push|Leave your changes uncommitted/);
    // gh itself is the computer's (issues, CI); no pull request is the run's own to open.
    const told = [runContext({ ...scratch, computer }), leadGuide({ computer, repository: false })].join("\n");
    expect(told).not.toMatch(/pull request/i);
  });

  it("a computer run still has its computer: shell, git and gh, the test database, the browser", () => {
    const text = runInstructions({ ...scratch, computer: true });
    expect(text).toContain(computerLines({ repository: false }));
    expect(text).toContain("You have a shell, the internet, git and gh");
    expect(text).toContain("A test database is at $POLVO_TEST_DATABASE_URL");
    expect(text).toContain(BROWSER_LINE);
    expect(text).toContain("say in plain words what you did and what waits on the owner");
  });

  it("its context has no pull request line even on a computer run, and a repository run's has", () => {
    expect(runContext({ ...scratch, computer: true })).not.toContain(COMPUTER_RUN_LINE);
    expect(runContext({ ...base, computer: true, repository: false })).not.toContain(COMPUTER_RUN_LINE);
    expect(runContext({ ...base, computer: true, repository: true })).toContain(COMPUTER_RUN_LINE);
  });
});
