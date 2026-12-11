import { describe, expect, it } from "vitest";

import { skillFiles, skillsRootOf } from "@polvo/acp";
import { removeRunDirs, tempRunRequest } from "@polvo/kernel/testing";

import { resolve } from "node:path";

import {
  buildClaudeArgs,
  CLAUDE_HOME_READ_DENIED,
  claudeSkillFiles,
  DEFAULT_BASH_ALLOW,
  outsideDenies,
  readableSkillsDirOf,
  skillsPluginDirOf,
} from "../src/args.js";
import { ClaudeError } from "../src/errors.js";

const SKILLS = [{ name: "Work loop", description: "d", body: "b" }];
/** The hashed skills folder of `SKILLS` in `stateDir`. */
const hashed = (stateDir: string) => skillsRootOf(stateDir, "claude", claudeSkillFiles(SKILLS));

const req = (over: Parameters<typeof tempRunRequest>[0] = {}) => {
  const r = tempRunRequest(over);
  removeRunDirs(r);
  return r;
};

/** The values after a variadic flag, up to the next flag. */
function values(args: string[], flag: string): string[] {
  const at = args.indexOf(flag);
  if (at === -1) return [];
  const out: string[] = [];
  for (const a of args.slice(at + 1)) {
    if (a.startsWith("--")) break;
    out.push(a);
  }
  return out;
}
const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

/**
 * Whether an absolute-path `Read(...)` deny covers `path`: `Read(/<dir>/**)` for anything under
 * `<dir>`, `Read(/<file>)` for that path alone. Only the shapes this package writes.
 */
function readDenied(deny: string[], path: string): boolean {
  return deny.some((d) => {
    const m = /^Read\(\/(\/.*)\)$/.exec(d);
    if (!m) return false;
    const p = m[1]!;
    return p.endsWith("/**") ? path.startsWith(p.slice(0, -2)) : path === p;
  });
}

const base = {
  mode: "start" as const,
  conversationId: "0c0e5f7e-0000-4000-8000-000000000001",
  settingsFile: "/run/claude-settings.json",
  mcpConfigFile: "/run/claude-mcp.json",
  instructionsFile: "/run/claude-instructions.md",
  pluginDir: null,
  permissionTool: false,
};

describe("claude argv", () => {
  it("edit: accept edits, explicit tools, prompts refused, never a bypass", () => {
    const r = req({
      mcp: {
        name: "polvo",
        url: "http://127.0.0.1:1/mcp",
        token: "tok-secret",
        tools: ["page_publish", "wait"],
      },
    });
    const args = buildClaudeArgs({ ...base, req: r });
    expect(args.slice(0, 5)).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
    ]);
    expect(value(args, "--session-id")).toBe(base.conversationId);
    expect(value(args, "--permission-mode")).toBe("acceptEdits");
    expect(value(args, "--permission-prompts")).toBe("none");
    expect(value(args, "--setting-sources")).toBe("");
    expect(value(args, "--settings")).toBe(base.settingsFile);
    expect(args).toContain("--strict-mcp-config");
    expect(values(args, "--tools")).toEqual(["Read", "Write", "Edit", "Glob", "Grep", "Bash"]);
    const wd = resolve(r.workdir);
    // reads and edits are scoped to the checkout, never allowed bare
    expect(values(args, "--allowedTools")).toEqual([
      `Read(/${wd}/**)`,
      `Edit(/${wd}/**)`,
      ...DEFAULT_BASH_ALLOW,
      "mcp__polvo__page_publish",
      "mcp__polvo__wait",
    ]);
    const deny = values(args, "--disallowedTools");
    expect(deny).toEqual(
      expect.arrayContaining([
        "WebFetch",
        "WebSearch",
        "Bash(git push:*)",
        "Bash(curl:*)",
        "Read(**/.env*)",
        "Read(~/.ssh/**)",
        "Edit(~/.aws/**)",
        "Write(~/.claude/**)",
        "Read(~/Library/Keychains/**)",
      ]),
    );
    expect(deny.some((d) => d.includes(r.runDir))).toBe(true);
    expect(value(args, "--max-turns")).toBe("320");
    expect(value(args, "--max-budget-usd")).toBe("5.000000");
    expect(value(args, "--append-system-prompt-file")).toBe(base.instructionsFile);
    expect(args.join(" ")).not.toMatch(/bypass|dangerously|tok-secret/i);
    expect(args).not.toContain("--model");
  });

  it("resume uses --resume; the budget includes what the conversation already cost", () => {
    const r = req({
      conversationId: "c-1",
      priorCostMicrousd: 1_500_000,
      model: "claude-opus-5-5",
    });
    const args = buildClaudeArgs({ ...base, req: r, mode: "resume", conversationId: "c-1" });
    expect(value(args, "--resume")).toBe("c-1");
    expect(args).not.toContain("--session-id");
    expect(value(args, "--max-budget-usd")).toBe("6.500000");
    expect(value(args, "--model")).toBe("claude-opus-5-5");
    expect(args).not.toContain("--fork-session");
  });

  it("a subscription run (no dollar cap from the engine) gets no --max-budget-usd", () => {
    const r = req({ priorCostMicrousd: 1_500_000 });
    const args = buildClaudeArgs({
      ...base,
      req: { ...r, limits: { ...r.limits, maxCostMicrousd: Number.POSITIVE_INFINITY } },
    });
    expect(args).not.toContain("--max-budget-usd");
    expect(value(args, "--max-turns")).toBe("320");
  });

  it("a fork resumes a copy with --fork-session; a start never forks", () => {
    const r = req({ conversationId: "c-1", fork: true, purpose: "summary" });
    const forked = buildClaudeArgs({ ...base, req: r, mode: "resume", conversationId: "c-1" });
    expect(value(forked, "--resume")).toBe("c-1");
    expect(forked).toContain("--fork-session");
    const started = buildClaudeArgs({ ...base, req: r, mode: "start", conversationId: "c-2" });
    expect(started).not.toContain("--fork-session");
  });

  it("network on keeps the web tools and allows them", () => {
    const args = buildClaudeArgs({ ...base, req: req({ network: true }) });
    expect(values(args, "--tools")).toEqual(expect.arrayContaining(["WebFetch", "WebSearch"]));
    expect(values(args, "--disallowedTools")).not.toContain("WebFetch");
  });

  it("read: dontAsk with read-only tools and no shell", () => {
    const r = req({ permission: "read" });
    const args = buildClaudeArgs({ ...base, req: r });
    expect(value(args, "--permission-mode")).toBe("dontAsk");
    expect(values(args, "--tools")).toEqual(["Read", "Glob", "Grep"]);
    expect(values(args, "--allowedTools")).toEqual([`Read(/${resolve(r.workdir)}/**)`]);
  });

  it("summary purpose is read-only, without app tools or the permission tool", () => {
    const r = req({
      purpose: "summary",
      mcp: { name: "polvo", url: "u", token: "t", tools: ["x_y"] },
    });
    const args = buildClaudeArgs({ ...base, req: r, mcpConfigFile: null, permissionTool: true });
    expect(value(args, "--permission-mode")).toBe("dontAsk");
    expect(values(args, "--allowedTools")).toEqual([`Read(/${resolve(r.workdir)}/**)`]);
    expect(args).not.toContain("--permission-prompt-tool");
  });

  it("compact purpose is read-only too: no app tools, no permission tool, no skills", () => {
    const r = req({
      purpose: "compact",
      prompt: "/compact",
      mcp: { name: "polvo", url: "u", token: "t", tools: ["x_y"] },
      network: true,
    });
    const args = buildClaudeArgs({ ...base, req: r, mcpConfigFile: null, permissionTool: true });
    expect(value(args, "--permission-mode")).toBe("dontAsk");
    expect(values(args, "--tools")).toEqual(["Read", "Glob", "Grep"]);
    expect(values(args, "--allowedTools")).toEqual([`Read(/${resolve(r.workdir)}/**)`]);
    expect(args).not.toContain("--permission-prompt-tool");
  });

  it("the permission tool, when switched on, routes prompts to mcp__polvo__permission", () => {
    const r = req({ mcp: { name: "polvo", url: "u", token: "t", tools: [] } });
    const args = buildClaudeArgs({ ...base, req: r, permissionTool: true });
    expect(value(args, "--permission-prompts")).toBe("host");
    expect(value(args, "--permission-prompt-tool")).toBe("mcp__polvo__permission");
    // without the proxy it cannot be asked: prompts are refused
    const none = buildClaudeArgs({
      ...base,
      req: req(),
      mcpConfigFile: null,
      permissionTool: true,
    });
    expect(value(none, "--permission-prompts")).toBe("none");
  });

  it("skills come as a plugin directory, and the Skill tool with them", () => {
    const args = buildClaudeArgs({ ...base, req: req(), pluginDir: "/run/claude-plugin" });
    expect(value(args, "--plugin-dir")).toBe("/run/claude-plugin");
    expect(values(args, "--tools")).toContain("Skill");
    expect(values(args, "--allowedTools")).toContain("Skill");
  });

  it("the run's skills folder, in the space's state folder, is readable and never writable", () => {
    // As on a server: the run folder and the state folder under /var/lib/polvo.
    const runDir = "/var/lib/polvo/runs/r1";
    const stateDir = "/var/lib/polvo/harness-state/abcd";
    const r = req({ workdir: "/var/lib/polvo/checkouts/abcd/s1", runDir, stateDir, runId: "r1", skills: SKILLS });
    const plugin = hashed(stateDir);
    expect(plugin).toMatch(/^\/var\/lib\/polvo\/harness-state\/abcd\/claude\/skills\/[0-9a-f]{32}$/);
    expect(skillsPluginDirOf(r)).toBe(plugin);
    const reference = `${plugin}/skills/work-loop/references/board.md`;
    for (const permission of ["edit", "read"] as const) {
      const args = buildClaudeArgs({ ...base, req: { ...r, permission }, pluginDir: plugin });
      expect(value(args, "--plugin-dir")).toBe(plugin);
      const allow = values(args, "--allowedTools");
      const deny = values(args, "--disallowedTools");
      expect(allow).toContain(`Read(/${plugin}/**)`);
      expect(readDenied(deny, reference)).toBe(false);
      // Never writable: no edit allow, an Edit and a Write deny on the folder.
      expect(allow.filter((a) => a.includes(plugin) && !a.startsWith("Read("))).toEqual([]);
      expect(deny).toEqual(expect.arrayContaining([`Edit(/${plugin}/**)`, `Write(/${plugin}/**)`]));
      // The run folder stays denied whole, exactly as without skills.
      expect(deny).toEqual(
        expect.arrayContaining(["Read", "Edit", "Write"].map((t) => `${t}(/${runDir}/**)`)),
      );
      expect(deny.filter((d) => d.includes(runDir))).toEqual(
        values(buildClaudeArgs({ ...base, req: { ...r, permission, skills: [] } }), "--disallowedTools").filter(
          (d) => d.includes(runDir),
        ),
      );
    }
  });

  it("a state folder on another root keeps that root open for the skills folder", () => {
    const stateDir = "/srv/polvo/harness-state/abcd";
    const r = req({ workdir: "/home/polvo/work/s1", stateDir, runId: "r1", skills: SKILLS });
    const plugin = hashed(stateDir);
    const deny = values(buildClaudeArgs({ ...base, req: r, pluginDir: plugin }), "--disallowedTools");
    expect(deny).not.toContain("Read(//srv/**)");
    expect(readDenied(deny, `${plugin}/skills/s/SKILL.md`)).toBe(false);
    expect(deny).toContain("Read(//etc/**)");
    // Without skills, that root is denied as before.
    const none = values(buildClaudeArgs({ ...base, req: { ...r, skills: [] } }), "--disallowedTools");
    expect(none).toContain("Read(//srv/**)");
  });

  it("without a state folder the plugin stays in the run folder: no new rules, the run folder shut", () => {
    const runDir = "/var/lib/polvo/runs/r1";
    const r = req({ workdir: "/var/lib/polvo/checkouts/abcd/s1", runDir, skills: SKILLS });
    expect(skillsPluginDirOf(r)).toBe(`${runDir}/claude-plugin`);
    const args = buildClaudeArgs({ ...base, req: r, pluginDir: `${runDir}/claude-plugin` });
    expect(values(args, "--allowedTools").join(" ")).not.toContain(runDir);
    expect(values(args, "--disallowedTools")).toContain(`Read(/${runDir}/**)`);
  });

  it("an untrusted run gets no skills folder and no rules for one, whatever it is handed", () => {
    const stateDir = "/var/lib/polvo/harness-state/abcd";
    const r = req({ workdir: "/var/lib/polvo/checkouts/abcd/s1", stateDir, runId: "r1", skills: SKILLS, profile: "untrusted" });
    expect(skillsPluginDirOf(r)).toBeNull();
    const args = buildClaudeArgs({ ...base, req: r, pluginDir: hashed(stateDir) });
    expect(args.join(" ")).not.toContain(`${stateDir}/claude`);
    expect(args).not.toContain("--plugin-dir");
  });

  it("the skills folder is named for the skills, not the run: the same skills, the same path", () => {
    const stateDir = "/var/lib/polvo/harness-state/abcd";
    const r = req({ stateDir, runId: "r1", skills: SKILLS });
    const plugin = readableSkillsDirOf(r);
    expect(plugin).toBe(hashed(stateDir));
    expect(readableSkillsDirOf(req({ stateDir, runId: "r2", skills: SKILLS }))).toBe(plugin);
    expect(readableSkillsDirOf({ ...r, skills: [{ ...SKILLS[0]!, body: "changed" }] })).not.toBe(plugin);
    // Its parts: the state folder resolved, the harness id, the base's `skills/`.
    expect(readableSkillsDirOf({ ...r, stateDir: "/var/lib/polvo/x/../harness-state/abcd" })).toBe(plugin);
    for (const over of [{ purpose: "summary" as const }, { purpose: "compact" as const }, { profile: "untrusted" as const }, { skills: [] }])
      expect(readableSkillsDirOf({ ...r, ...over })).toBeNull();
    const noState = { ...r };
    delete noState.stateDir;
    expect(readableSkillsDirOf(noState)).toBeNull();
  });

  it("extra allowed rules from the settings apply to edit runs only", () => {
    const edit = buildClaudeArgs({ ...base, req: req(), extraAllowedTools: ["Bash(make:*)"] });
    expect(values(edit, "--allowedTools")).toContain("Bash(make:*)");
    const read = buildClaudeArgs({
      ...base,
      req: req({ permission: "read" }),
      extraAllowedTools: ["Bash(make:*)"],
    });
    expect(values(read, "--allowedTools")).not.toContain("Bash(make:*)");
  });

  it("the agent's memory, linked in from outside the checkout, is readable and editable", () => {
    const memoryDir = "/var/lib/polvo/memory/abcd/scout";
    const r = req({ workdir: "/var/lib/polvo/checkouts/abcd/s1", memoryDir });
    const allow = values(buildClaudeArgs({ ...base, req: r }), "--allowedTools");
    expect(allow).toEqual(
      expect.arrayContaining([`Read(/${memoryDir}/**)`, `Edit(/${memoryDir}/**)`]),
    );
    // Only this agent's folder: not the memory root (its .git) nor another agent's folder.
    expect(allow.some((a) => a.includes("/memory/abcd/**"))).toBe(false);
    const read = values(
      buildClaudeArgs({ ...base, req: req({ ...r, permission: "read" }) }),
      "--allowedTools",
    );
    expect(read).toContain(`Read(/${memoryDir}/**)`);
    expect(read).not.toContain(`Edit(/${memoryDir}/**)`);
  });

  it("the space's shared folder gets the agent folder's rules, never the memory root's", () => {
    const memoryDir = "/var/lib/polvo/memory/abcd/scout";
    const knowledgeDir = "/var/lib/polvo/memory/abcd/_shared";
    const r = req({ workdir: "/var/lib/polvo/checkouts/abcd/s1", memoryDir, knowledgeDir });
    const allow = values(buildClaudeArgs({ ...base, req: r }), "--allowedTools");
    expect(allow).toEqual(
      expect.arrayContaining([
        `Read(/${memoryDir}/**)`,
        `Edit(/${memoryDir}/**)`,
        `Read(/${knowledgeDir}/**)`,
        `Edit(/${knowledgeDir}/**)`,
      ]),
    );
    expect(allow.some((a) => a.includes("/memory/abcd/**"))).toBe(false);
    const read = values(
      buildClaudeArgs({ ...base, req: req({ ...r, permission: "read" }) }),
      "--allowedTools",
    );
    expect(read).toContain(`Read(/${knowledgeDir}/**)`);
    expect(read).not.toContain(`Edit(/${knowledgeDir}/**)`);
    // On another root, that root stays open as for the agent's folder.
    const deny = values(
      buildClaudeArgs({
        ...base,
        req: req({ workdir: "/home/polvo/work/s1", knowledgeDir: "/srv/polvo/memory/abcd/_shared" }),
      }),
      "--disallowedTools",
    );
    expect(deny).not.toContain("Read(//srv/**)");
  });

  it("a memory folder on another root keeps that root open; one inside the workdir adds nothing", () => {
    const deny = values(
      buildClaudeArgs({
        ...base,
        req: req({ workdir: "/home/polvo/work/s1", memoryDir: "/srv/polvo/memory/abcd/scout" }),
      }),
      "--disallowedTools",
    );
    expect(deny).not.toContain("Read(//srv/**)");
    expect(deny).toContain("Read(//etc/**)");
    const inside = buildClaudeArgs({
      ...base,
      req: req({ workdir: "/home/polvo/work/s1", memoryDir: "/home/polvo/work/s1/mem" }),
    });
    expect(values(inside, "--allowedTools").filter((a) => a.includes("/mem"))).toEqual([]);
  });

  it("extra folders: one --add-dir each, with the checkout's read and edit rules", () => {
    const workdir = "/var/lib/polvo/checkouts/abcd/s1";
    const web = "/var/lib/polvo/checkouts/abcd/s1--w2";
    const docs = "/srv/polvo/checkouts/abcd/s1--w3";
    const r = req({ workdir, extraDirs: [web, docs, web, `${workdir}/inside`] });
    const args = buildClaudeArgs({ ...base, req: r });
    const added = args.flatMap((a, i) => (args[i - 1] === "--add-dir" ? [a] : []));
    // Each once, never the workdir or anything inside it.
    expect(added).toEqual([web, docs]);
    const allow = values(args, "--allowedTools");
    for (const d of [web, docs])
      expect(allow).toEqual(expect.arrayContaining([`Read(/${d}/**)`, `Edit(/${d}/**)`]));
    // A folder on another root keeps that root open.
    expect(values(args, "--disallowedTools")).not.toContain("Read(//srv/**)");
    // --add-dir takes several values: the next flag must follow it directly.
    expect(args[args.lastIndexOf("--add-dir") + 2]).toMatch(/^--/);

    const read = values(
      buildClaudeArgs({ ...base, req: req({ ...r, permission: "read" }) }),
      "--allowedTools",
    );
    expect(read).toContain(`Read(/${web}/**)`);
    expect(read).not.toContain(`Edit(/${web}/**)`);
  });

  it("extra folders are never given to an untrusted run, and none means no --add-dir", () => {
    const untrusted = buildClaudeArgs({
      ...base,
      mcpConfigFile: null,
      req: req({ profile: "untrusted", extraDirs: ["/data/checkouts/x/s1--w2"] }),
    });
    expect(untrusted).not.toContain("--add-dir");
    expect(untrusted.join(" ")).not.toContain("s1--w2");
    expect(buildClaudeArgs({ ...base, req: req() })).not.toContain("--add-dir");
  });

  it("~/.claude: never edited; transcripts and secrets unreadable, the saved tool outputs readable", () => {
    for (const r of [req(), req({ profile: "untrusted" }), req({ permission: "read" })]) {
      const deny = values(buildClaudeArgs({ ...base, req: r }), "--disallowedTools");
      expect(deny).toEqual(expect.arrayContaining(["Edit(~/.claude/**)", "Write(~/.claude/**)"]));
      // A deny beats the CLI's own allowance for `projects/<project>/<session>/tool-results/`.
      expect(deny).not.toContain("Read(~/.claude/**)");
      const claudeReads = deny.filter((d) => d.startsWith("Read(~/.claude/"));
      expect(claudeReads).toEqual(CLAUDE_HOME_READ_DENIED.map((p) => `Read(~/.claude/${p})`));
      expect(claudeReads).toEqual(
        expect.arrayContaining([
          "Read(~/.claude/**/*.jsonl)",
          "Read(~/.claude/.credentials.json)",
          "Read(~/.claude/shell-snapshots/**)",
        ]),
      );
      // None names the projects folder or a saved output's file type.
      expect(claudeReads.join(" ")).not.toMatch(/projects|tool-results|\.txt/);
      expect(deny).toEqual(expect.arrayContaining(["Read(~/.claude.json)"]));
    }
  });

  it("outside roots are denied unless they hold the workdir", () => {
    const denies = outsideDenies("/Users/someone/work/repo");
    expect(denies).toEqual(
      expect.arrayContaining(["Read(//etc/**)", "Edit(//etc/**)", "Write(//tmp/**)"]),
    );
    expect(denies).not.toContain("Read(//Users/**)");
  });

  it("macOS /private links: a /private/tmp checkout denies neither /tmp nor /private", () => {
    const denies = outsideDenies("/private/tmp/run/work");
    expect(denies).not.toContain("Read(//tmp/**)");
    expect(denies).not.toContain("Read(//private/**)");
    expect(denies).toContain("Read(//Users/**)");
    const viaLink = outsideDenies("/tmp/run/work");
    expect(viaLink).not.toContain("Read(//private/**)");
  });
});

describe("claudeSkillFiles", () => {
  const REVIEW = {
    name: "Review a change",
    description: "d",
    body: "b",
    files: [{ path: "refs/checklist.md", content: "- tests" }],
  };

  it("is the plugin manifest, then the skills under `skills/`, as the base lays them out", () => {
    const files = claudeSkillFiles([REVIEW]);
    expect(files.map((f) => f.path)).toEqual([
      ".claude-plugin/plugin.json",
      "skills/review-a-change/SKILL.md",
      "skills/review-a-change/refs/checklist.md",
    ]);
    expect(JSON.parse(files[0]!.content)).toEqual({
      name: "polvo",
      version: "1.0.0",
      description: "Skills of this polvo agent",
    });
    expect(files.slice(1)).toEqual(skillFiles([REVIEW], "skills"));
  });

  it("a bundled file that escapes its skill folder is a ClaudeError bad_path", () => {
    const bad = { ...REVIEW, files: [{ path: "../x", content: "x" }] };
    let thrown: unknown;
    try {
      claudeSkillFiles([bad]);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ClaudeError);
    expect(thrown).toMatchObject({ code: "bad_path", message: 'skill file "../x" escapes its skill directory' });
  });
});
