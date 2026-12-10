// What the plugin writes on GitHub names no product (#234): the frozen `[auto-review]` and
// `[auto-fix]` forms, and the old trailer still read. The hidden `<!-- polvo:… -->` markers and
// branch names are the only places the name may appear.
import type { GithubFindingV2 } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { ciReadyLine, unreadWords } from "../src/ci.js";
import { buildCiPaused } from "../src/ci-pause.js";
import { CI_UNREAD } from "../src/loop.js";
import { hasValidMark, markedLedgerId, markKeyOf, runMark } from "../src/mark.js";
import {
  agentInline,
  agentMarkdown,
  buildEscalation,
  buildFixPr,
  buildFixReply,
  buildFixStopped,
  buildQuestion,
  buildReady,
  buildReview,
  buildReviewsUsed,
  buildRoundsUsed,
  buildTooLarge,
  CI_CHECKS,
  diffIndex,
  fixCommitMessage,
  fixMarker as fixMarkerOf,
  fixTitle,
  POLVO_MARKER_RE,
} from "../src/markdown.js";
import { buildInAppReply } from "../src/questions.js";
import type { FakeGithub } from "../src/testing/index.js";
import { productNamed, visibleText, type World } from "./support.js";

const ID = "11111111-1111-4111-8111-111111111111";
const ZWSP = "\u200b";
const same = (s: string) => s;
const minor: GithubFindingV2 = {
  severity: "minor",
  category: "typo",
  path: "src/a.ts",
  line: 2,
  title: "Typo",
  body: "Spelled wrong.",
  fix: "Rename it.",
  question: null,
  options: null,
  recommended: null,
  decision: null,
};
const question: GithubFindingV2 = {
  severity: "needs_human",
  category: "design",
  path: null,
  line: null,
  title: "Which store?",
  body: "Pick one.",
  fix: null,
  question: "Which store?",
  options: ["Postgres", "Valkey"],
  recommended: "Postgres",
  decision: null,
};

describe("the frozen forms (#234)", () => {
  it("heads and signs a review `[auto-review]`, and marks the recommended option", () => {
    const built = buildReview({
      findings: { version: 2, summary: "s", findings: [question] },
      diff: diffIndex([]),
      ledgerId: ID,
      redact: same,
    });
    expect(built.body.startsWith("### [auto-review]\n")).toBe(true);
    expect(built.body).toContain(
      "\n_Posted by an automated reviewer. Its findings are an agent's reading, not a verdict._\n",
    );
    expect(built.body).toContain("- Postgres · recommended\n");
    expect(built.body).toContain(`<!-- polvo:review run=${ID} -->`);
    expect(buildQuestion({ finding: question, questionId: ID, redact: same })).toContain(
      "- Postgres · recommended\n- Valkey",
    );
  });

  it("heads and signs a fix `[auto-fix]`, stopped or not", () => {
    const base = {
      prNumber: 3,
      reviewUrl: null,
      findings: [minor],
      checks: { kind: "none" as const },
      ledgerId: ID,
      redact: same,
    };
    const pr = buildFixPr(base);
    expect(pr.startsWith("### [auto-fix]\n")).toBe(true);
    expect(pr).toContain("\n_Made by an automated fixer. Review it like any other change._\n");
    const stopped = buildFixPr({ ...base, stopped: "The fix was not added." });
    expect(stopped.startsWith("### [auto-fix]\n")).toBe(true);
    expect(stopped).toContain("\n_Made by an automated fixer._\n");
  });

  it("says a stop as `[auto-fix] stopped`", () => {
    const text = buildFixStopped({
      why: "the fix run did not finish.",
      ledgerId: ID,
      label: "needs-human",
    });
    expect(text.startsWith("### [auto-fix] stopped\n")).toBe(true);
    expect(text).toContain("\n[auto-fix] stopped: the fix run did not finish.\n");
    expect(text).toContain("It is labelled `needs-human`. Re-run it, or push a fix.");
  });

  it("says a CI wait as `[auto-fix] waiting for CI`", () => {
    expect(buildCiPaused("a".repeat(40)).startsWith("### [auto-fix] waiting for CI\n")).toBe(true);
  });

  it("titles the fix `[auto-fix] findings in #N` and ends its commit with `Auto-Run:`", () => {
    expect(fixTitle(45)).toBe("[auto-fix] findings in #45");
    expect(fixCommitMessage(45, ID, "f".repeat(64))).toBe(
      `[auto-fix] findings in #45\n\nAuto-Run: ${ID} ${"f".repeat(64)}`,
    );
    expect(fixCommitMessage(45, ID)).toBe(`[auto-fix] findings in #45\n\nAuto-Run: ${ID}`);
  });

  it("posts an in-app answer as the owner's", () => {
    expect(buildInAppReply("Valkey", ID)).toBe(
      `Answer from the owner: Valkey\n\n<!-- polvo:answer id=${ID} -->`,
    );
  });
});

describe("no product name on GitHub (#234)", () => {
  const POLVO = /polvo/i;
  const failed = {
    command: "pnpm test",
    status: "failed" as const,
    exit: 1,
    timedOut: false,
    durationMs: 1000,
    tail: "",
  };
  const checks = {
    kind: "ran" as const,
    tries: 1,
    brokenAfterTries: false,
    rows: [
      {
        command: "pnpm test",
        install: false,
        baseline: failed,
        fix: failed,
        secondRun: null,
        verdict: "env" as const,
        diff: null,
      },
    ],
  };

  it("in every comment, body and title the builders make", () => {
    const fix = {
      prNumber: 3,
      reviewUrl: "https://github.com/acme/app/pull/3#review-1",
      findings: [minor],
      ledgerId: ID,
      redact: same,
    };
    const texts = [
      buildReview({
        findings: { version: 2, summary: "s", findings: [minor, question] },
        diff: diffIndex([]),
        ledgerId: ID,
        redact: same,
        questionsApart: true,
      }).body,
      buildQuestion({ finding: question, questionId: ID, redact: same, wholePr: true }),
      buildReviewsUsed({ reviews: 2, ledgerId: ID }),
      buildTooLarge({ lines: "4,000", limit: "3,000", ledgerId: ID }),
      buildFixStopped({ why: "it could not finish the fix.", ledgerId: ID, label: "needs-human" }),
      fixTitle(3),
      buildFixPr({ ...fix, checks }),
      buildFixPr({ ...fix, checks: { kind: "ci" } }),
      buildFixPr({
        ...fix,
        checks: { kind: "dev_mode" },
        landed: { sha: "c".repeat(40), branch: "feature-1", opened: false },
      }),
      buildFixPr({
        ...fix,
        checks: { kind: "none" },
        landed: { sha: "c".repeat(40), branch: "feature-1", opened: true },
      }),
      buildFixPr({ ...fix, checks: { kind: "none" }, stopped: "The fix was not added." }),
      buildFixReply({ fixPrNumber: 4, draft: true, ledgerId: ID }),
      buildFixReply({ fixPrNumber: null, draft: false, ledgerId: ID }),
      buildFixReply({ fixPrNumber: 4, draft: false, ledgerId: ID, into: { branch: "v0.5.0", held: "a version branch", findings: [minor], redact: same } }),
      buildFixReply({ fixPrNumber: null, draft: false, ledgerId: ID, into: { branch: "v0.5.0", held: "the default branch", findings: [minor], redact: same } }),
      buildFixPr({ ...fix, checks: { kind: "ci" }, into: { branch: "v0.5.0", held: "a version branch" } }),
      buildReady({
        fixed: 1,
        decisions: 0,
        checks: [{ command: "pnpm test", install: false, passed: false, env: true }],
        headSha: "a".repeat(40),
        ledgerId: ID,
      }),
      buildRoundsUsed({ rounds: 2, findings: [minor], ledgerId: ID, redact: same }),
      buildEscalation({ findings: [question], reviewId: ID, redact: same }),
      buildCiPaused("a".repeat(40)),
      buildCiPaused("a".repeat(40), { state: "unknown", text: CI_UNREAD }),
      buildInAppReply("Valkey", ID),
      CI_CHECKS,
      unreadWords([
        { source: "check runs", denied: true },
        { source: "commit statuses", denied: false },
      ]),
      ciReadyLine({
        state: "unknown",
        failed: [],
        reran: false,
        total: 0,
        unread: [{ source: "workflow runs", denied: false }],
      }),
      ciReadyLine({
        state: "green",
        failed: [],
        reran: false,
        total: 2,
        unread: [{ source: "check runs", denied: true }],
      }),
    ];
    for (const text of texts) expect(visibleText(text)).not.toMatch(POLVO);
  });
});

describe("the sweep over a test world (#234)", () => {
  const sweep = (o: {
    writes?: { method: string; path: string; body: unknown }[];
    commits?: string[];
    published?: { title: string; body: string }[];
    quoted?: string[];
  }) =>
    productNamed({
      gh: { state: { writes: o.writes ?? [] } } as unknown as FakeGithub,
      workspaces: {
        commits: (o.commits ?? []).map((message) => ({ message })),
        published: o.published ?? [],
      } as unknown as World["workspaces"],
      quoted: o.quoted ?? [],
    });

  it("reads past the hidden markers, branch names and quoted words, and nowhere else", () => {
    const ok = `### [auto-fix]\n\nAdded to \`polvo/fix-1-abcdef123456\`.\n<!-- polvo:fix run=${ID} -->`;
    expect(
      sweep({
        writes: [{ method: "POST", path: "/repos/acme/app/issues/1/comments", body: { body: ok } }],
      }),
    ).toEqual([]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/repos/acme/app/pulls",
            body: { title: "t", body: "b", head: "polvo/fix-1-a", base: "release/polvo-x" },
          },
        ],
      }),
    ).toEqual([]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/graphql",
            body: { query: "mutation polvo", variables: { body: "Hi" } },
          },
        ],
      }),
    ).toEqual([]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/repos/acme/app/issues/1/comments",
            body: { body: "Answer from the owner: Ask @​polvo" },
          },
        ],
        quoted: ["Ask @polvo"],
      }),
    ).toEqual([]);
    // What it catches: a comment, a reply in a GraphQL mutation, a commit message, a fix PR's title.
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/repos/acme/app/issues/1/comments",
            body: { body: "### polvo review" },
          },
        ],
      }),
    ).toEqual(["### polvo review"]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/graphql",
            body: { query: "q", variables: { body: "Answered in Polvo: x" } },
          },
        ],
      }),
    ).toHaveLength(1);
    expect(sweep({ commits: [`x\n\nPolvo-Run: ${ID}`] })).toHaveLength(1);
    expect(sweep({ published: [{ title: "polvo: fix findings in #1", body: "b" }] })).toEqual([
      "polvo: fix findings in #1",
    ]);
  });
});

describe("the trailer, old and new (#234)", () => {
  const key = markKeyOf("cd".repeat(32))("99999999-9999-4999-8999-999999999999")!;
  const parent = "e".repeat(40);
  const mark = runMark(key, { repo: "acme/app", ledgerId: ID, parentSha: parent });
  const commit = (message: string) => ({
    sha: "1".repeat(40),
    commit: { message },
    author: null,
    committer: null,
    parents: [{ sha: parent }],
  });

  it("reads `Auto-Run:` and the old `Polvo-Run:` alike: the mark does not cover the name", () => {
    for (const message of [
      fixCommitMessage(1, ID, mark),
      `polvo: fix findings in #1\n\nPolvo-Run: ${ID} ${mark}`,
    ]) {
      expect(hasValidMark(key, "acme/app", commit(message))).toBe(true);
      expect(markedLedgerId(commit(message))).toBe(ID);
    }
    expect(hasValidMark(key, "acme/app", commit(`x\n\nOther-Run: ${ID} ${mark}`))).toBe(false);
    expect(markedLedgerId(commit(`x\n\nOther-Run: ${ID} ${mark}`))).toBeNull();
  });
});

describe("agent markdown: the allowlist (contract §5)", () => {
  /** The lines of `text` outside fenced code, the way GitHub splits them. */
  const outsideFences = (text: string) => {
    let open: string | null = null;
    return text.split("\n").filter((l) => {
      const f = /^(`{3,}|~{3,})/.exec(l);
      if (open) {
        if (f && l.trim() === l.trim()[0]!.repeat(l.trim().length) && l.trim().length >= open.length) open = null;
        return false;
      }
      if (f) {
        open = f[1]!;
        return false;
      }
      return true;
    });
  };
  /**
   * One line without its code spans, read as CommonMark does: a backslash escapes the next
   * character, and a run of n backticks is code up to the next run of exactly n; with none it is text.
   */
  const outsideCode = (line: string) => {
    let out = "";
    for (let i = 0; i < line.length; ) {
      if (line[i] === "\\") {
        out += line.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (line[i] !== "`") {
        out += line[i];
        i++;
        continue;
      }
      let n = 0;
      while (line[i + n] === "`") n++;
      const close = new RegExp("(?<!`)`{" + n + "}(?!`)", "g");
      close.lastIndex = i + n;
      const m = close.exec(line);
      if (m) i = m.index + n;
      else {
        out += line.slice(i, i + n);
        i += n;
      }
    }
    return out;
  };
  /** A mention or an issue reference GitHub would act on. */
  const BARE = /@[a-z]|#\d/i;
  /** A line's cells, split on unescaped pipes as GitHub does before it reads code spans. */
  const cells = (text: string) => text.split("\n").flatMap((l) => l.split(/(?<!\\)\|/));

  it("keeps emphasis, inline code, lists, quotes and tables", () => {
    const text = [
      "**A fatal error** before the answer does not stop `run()`.",
      "",
      "- first, with `a_b`",
      "- second",
      "",
      "> quoted _here_",
      "",
      "| Step | Result |",
      "| --- | --- |",
      "| `a || b` | ok |",
    ].join("\n");
    expect(agentMarkdown(text)).toBe(
      [
        "**A fatal error** before the answer does not stop `run()`.",
        "",
        "- first, with `a_b`",
        "- second",
        "",
        "> quoted _here_",
        "",
        "| Step | Result |",
        "| --- | --- |",
        "| `a \\|\\| b` | ok |",
      ].join("\n"),
    );
  });

  it("keeps a fenced block in a plain language and a mermaid one, as written", () => {
    const ts = "```ts\nif (!openSession(st.data) || cancelled) return; // @alice #12\n```";
    expect(agentMarkdown(ts)).toBe(ts);
    const mermaid = "```mermaid\nsequenceDiagram\n  A->>B: get_state\n  B--xA: fatal\n```";
    expect(agentMarkdown(mermaid)).toBe(mermaid);
    expect(agentMarkdown("~~~python\nx = 1\n~~~")).toBe("~~~python\nx = 1\n~~~");
  });

  it("turns a `suggestion` fence, or any info string that is not a plain name, into `text`", () => {
    expect(agentMarkdown("```suggestion\nrm -rf /\n```")).toBe("```text\nrm -rf /\n```");
    expect(agentMarkdown("```Suggestion\nx\n```")).toBe("```text\nx\n```");
    expect(agentMarkdown("~~~suggestion\nx\n~~~")).toBe("~~~text\nx\n~~~");
    expect(agentMarkdown("```{.js onclick=x}\nx\n```")).toBe("```text\nx\n```");
    // The rest of an info string goes: only its first word is kept.
    expect(agentMarkdown("```ts title=evil\nx\n```")).toBe("```ts\nx\n```");
    // An indented fence (in a list) is written at the start of the line, so GitHub reads it as written.
    expect(agentMarkdown("- a\n\n   ```suggestion\n   x\n   ```")).toBe("- a\n\n```text\nx\n```");
  });

  it("closes an unclosed fence, so the host's text after it is not swallowed", () => {
    expect(agentMarkdown("see\n```ts\nconst a = 1;")).toBe("see\n```ts\nconst a = 1;\n```");
    expect(agentMarkdown("````\n```\nstill code")).toBe("````\n```\nstill code\n````");
    // Cut by the length cap mid-fence: closed too.
    expect(agentMarkdown("```ts\n" + "x".repeat(50), 20)).toBe("```ts\n" + "x".repeat(14) + "\n```");
    const built = buildReview({
      findings: { version: 2, summary: "s", findings: [{ ...minor, path: null, line: null, body: "```\nopen", fix: "~~~\nopen" }] },
      diff: diffIndex([]),
      ledgerId: ID,
      redact: same,
    });
    expect(outsideFences(built.body)).toContain(reviewMarkerLine);
  });

  it("strips HTML, images and links, and keeps a URL as inline code", () => {
    const out = agentMarkdown('<img src=x onerror=1> <details><summary>x</summary> ![a](http://e.example/a.png) [b](https://e.example) see https://evil.example/x?a=1 and www.evil.example');
    expect(out).not.toMatch(/(?<!\\)<[a-z]/i);
    expect(out).toContain("\\<img src=x onerror=1>");
    expect(out).toContain("!\\[a\\](`http://e.example/a.png`)");
    expect(out).toContain("\\[b\\](`https://e.example`)");
    expect(out).toContain("`https://evil.example/x?a=1`");
    expect(out).toContain("`www.evil.example`");
    // An entity cannot spell a character back: `&#64;alice` stays text.
    expect(agentMarkdown("&#64;alice")).toBe(`&amp;#${ZWSP}64;alice`);
  });

  it("neutralizes mentions and issue references outside code, and leaves code as written", () => {
    const out = agentMarkdown("Ask @alice and @org/team about #12, GH-3 and acme/app#4; `@bob #5` stays.");
    expect(out).toBe(
      `Ask @${ZWSP}alice and @${ZWSP}org/team about #${ZWSP}12, GH-${ZWSP}3 and acme/app#${ZWSP}4; \`@bob #5\` stays.`,
    );
    for (const l of outsideFences(out)) expect(l.replace(/`[^`]*`/g, "")).not.toMatch(/@[a-z]|#\d|GH-\d/i);
    // A backtick with no partner is escaped, so what follows it is text GitHub links: it is neutralized.
    expect(agentMarkdown("`@carol and #7")).toBe(`\\\`@${ZWSP}carol and #${ZWSP}7`);
    // A backslash is literal: it cannot escape a backtick open and turn a code span into text.
    expect(agentMarkdown("\\`@dan`")).toBe("\\\\`@dan`");
    // In a table, a `|` in code would split the cell and leave the rest as text: it is escaped.
    expect(agentMarkdown("| a |\n| - |\n| `x|@erin` |")).toBe("| a |\n| - |\n| `x\\|@erin` |");
  });

  it("makes a heading bold text and a setext underline plain, so nothing outranks the host's headings", () => {
    expect(agentMarkdown("# Big\n## Smaller ##\n> ### Quoted\n- #### Listed\n#12 is not a heading")).toBe(
      `**Big**\n**Smaller**\n> **Quoted**\n- **Listed**\n#${ZWSP}12 is not a heading`,
    );
    expect(agentMarkdown("Title\n=====\n\nOther\n---")).toBe("Title\n\\=====\n\nOther\n\\---");
  });

  it("never carries a hidden marker, in text or in code", () => {
    const fake = `<!-- polvo:review run=${ID} -->`;
    for (const t of [fake, `\`${fake}\``, `\`\`\`\n${fake}\n\`\`\``]) expect(POLVO_MARKER_RE.test(agentMarkdown(t))).toBe(false);
  });

  it("escapes a `|` in code wherever a table may be, in a quote or a list too (review)", () => {
    for (const prefix of ["> ", "- ", "1. > "]) {
      const t = `${prefix}a | b | c\n${prefix}--- | --- | ---\n${prefix}x | \`y|@octocat #1 acme/app#1\`|z`;
      const out = agentMarkdown(t);
      expect(out).toContain("`y\\|@octocat #1 acme/app#1`");
      // Split on unescaped pipes as GitHub does before code spans: no cell holds a bare mention.
      for (const cell of out.split(/(?<!\\)\|/)) expect(cell.replace(/`[^`]*`/g, "")).not.toMatch(/@[a-z]|#\d/i);
    }
  });

  it("neutralizes a fence opened after a quote or list marker (review)", () => {
    for (const t of ["> ~~~suggestion\n> evil\n> ~~~", "- ~~~suggestion\n  evil\n  ~~~", "> ```suggestion\n> evil\n> ```"]) {
      const out = agentMarkdown(t);
      // No fence after a marker; one at the start of a line is lang-checked like any other.
      expect(out).not.toMatch(/^(?:[ \t]*(?:>|[-*+]|\d+[.)])[ \t]*)+(?:~~~|```)/m);
      expect(out).not.toMatch(/(?:~~~|```)suggestion/i);
    }
    expect(agentMarkdown("> ~~~suggestion")).toBe("> \\~\\~\\~suggestion");
    expect(agentMarkdown("~~struck~~")).toBe("~~struck~~");
  });

  it("keeps a URL inside emphasis or brackets as code, never autolinked (review)", () => {
    for (const [t, url] of [
      ["_https://evil.example/x_", "https://evil.example/x"],
      ["~https://evil.example/x~", "https://evil.example/x"],
      ["(https://evil.example/x)", "https://evil.example/x"],
      ["_www.evil.example_", "www.evil.example"],
    ] as const) {
      expect(agentMarkdown(t)).toContain(`\`${url}\``);
      expect(agentInline(t)).toContain(`\`${url}\``);
    }
  });

  it("passes a mermaid `click … href` through as written: GitHub's mermaid viewer is sandboxed (pinned)", () => {
    const m = '```mermaid\nflowchart LR\n  A-->B\n  click A href "https://evil.example"\n```';
    expect(agentMarkdown(m)).toBe(m);
  });

  it("caps the length", () => {
    expect(agentMarkdown("x".repeat(5000), 10)).toBe("x".repeat(10));
    expect(agentInline("y".repeat(500), 12)).toBe("y".repeat(12));
  });

  it("agentInline: one line, code kept, no block structure", () => {
    expect(agentInline("Fix `run()`\n```suggestion\nx\n```")).toBe("Fix `run()` ```suggestion x ```");
    expect(agentInline("a `x|y` b|c", 100, { table: true })).toBe("a `x\\|y` b\\|c");
    expect(agentInline("# h")).toBe("\\# h");
    expect(agentInline("~~~suggestion")).toBe("\\~\\~\\~suggestion");
    expect(agentInline("> q")).toBe("\\> q");
    expect(agentInline("see https://e.example/a).")).toBe("see `https://e.example/a`).");
  });

  it("keeps a URL's code and an agent code span touching it apart, so no run merges (review)", () => {
    expect(agentMarkdown("see https://e.example/x`` @alice ``")).toBe(
      `see \`https://e.example/x\`${ZWSP}\`\` @alice \`\``,
    );
    expect(agentMarkdown("``@alice``https://e.example")).toBe(`\`\`@alice\`\`${ZWSP}\`https://e.example\``);
    for (const t of [
      "see https://e.example/x`` @alice #12 acme/app#12 ``",
      "``@alice #12 acme/app#12``https://e.example/y and on",
      "see www.e.example`@alice #12`",
    ]) {
      for (const out of [agentMarkdown(t), agentInline(t), agentInline(t, 200, { table: true })]) {
        expect(out).toContain(`\`${ZWSP}\``);
        for (const l of outsideFences(out)) expect(outsideCode(l)).not.toMatch(BARE);
      }
    }
  });

  it("ends a URL at a `|`, so a table cell cannot split its code and free a mention (review)", () => {
    for (const prefix of ["", "> "]) {
      const out = agentMarkdown(`${prefix}| a |\n${prefix}| - |\n${prefix}| https://e.example/x|@alice #12 |`);
      expect(out).toContain(`| \`https://e.example/x\`|@${ZWSP}alice #${ZWSP}12 |`);
      for (const cell of cells(out)) expect(outsideCode(cell)).not.toMatch(BARE);
    }
    const inline = agentInline("see https://e.example/x|@alice #12 and www.e.example|#3", 200, { table: true });
    expect(inline).toBe(`see \`https://e.example/x\`\\|@${ZWSP}alice #${ZWSP}12 and \`www.e.example\`\\|#${ZWSP}3`);
    for (const cell of cells(inline)) expect(outsideCode(cell)).not.toMatch(BARE);
    // The host's own table in a fix: the title's cell.
    const pr = buildFixPr({
      prNumber: 3,
      reviewUrl: null,
      findings: [{ ...minor, title: "https://e.example/x|@alice #12" }],
      checks: { kind: "none" },
      ledgerId: ID,
      redact: same,
    });
    const row = pr.split("\n").find((l) => l.startsWith("| 🟡"))!;
    expect(row).toBe(`| 🟡 Minor | \`https://e.example/x\`\\|@${ZWSP}alice #${ZWSP}12 | \`src/a.ts:2\` |`);
    for (const cell of cells(row)) expect(outsideCode(cell)).not.toMatch(BARE);
  });

  it("never carries a hidden marker in a finding's path, which the schema lets through (review)", () => {
    const fake = `<!-- polvo:escalate review=${ID} -->`;
    const f: GithubFindingV2 = { ...minor, path: fake, line: null };
    const texts = [
      buildReview({ findings: { version: 2, summary: "s", findings: [f] }, diff: diffIndex([]), ledgerId: ID, redact: same }).body,
      buildQuestion({ finding: { ...question, path: fake, line: 1 }, questionId: ID, redact: same }),
      buildEscalation({ findings: [f], reviewId: ID, redact: same }),
      buildRoundsUsed({ rounds: 2, findings: [f], ledgerId: ID, redact: same }),
      buildFixPr({ prNumber: 3, reviewUrl: null, findings: [f, f], checks: { kind: "none" }, ledgerId: ID, redact: same }),
    ];
    for (const text of texts) {
      const lines = text.split("\n");
      // The real marker is the last line; the path is still shown above it, inert.
      expect(lines[lines.length - 1]).toMatch(POLVO_MARKER_RE);
      const rest = lines.slice(0, -1).join("\n");
      expect(rest).toContain(`\`<!-${ZWSP}- polvo:escalate review=${ID} -->`);
      expect(rest).not.toMatch(POLVO_MARKER_RE);
      expect(rest).not.toContain("<!--");
    }
  });
});

const reviewMarkerLine = `<!-- polvo:review run=${ID} -->`;

describe("the layout", () => {
  const bug: GithubFindingV2 = {
    severity: "major",
    category: "bug",
    path: "packages/plugins/pi/src/rpc.ts",
    line: 316,
    title: "A fatal error before the `get_state` answer does not stop `run()`",
    body: "A crash during start-up leaves the run **hanging** instead of failing.\n\n```ts\nif (!openSession(st.data) || cancelled) return;\n```",
    fix: "Check `fatal` before `openSession`.",
    question: null,
    options: null,
    recommended: null,
    decision: "Chose a guard over a rewrite because it is local.",
  };

  it("gives each finding a heading, a meta row, the explanation and a suggested fix, with rules between", () => {
    const built = buildReview({
      findings: { version: 2, summary: "Two problems, one **serious**.", findings: [bug, { ...minor, line: 99 }] },
      diff: diffIndex([]),
      ledgerId: ID,
      redact: same,
    });
    expect(built.body).toBe(
      [
        "### [auto-review]",
        "",
        "Two problems, one **serious**.",
        "",
        "**2 findings** · 🟠 Major: 1 · 🟡 Minor: 1 · 🔴 Needs a person: 0",
        "",
        "---",
        "",
        "#### 🟠 A fatal error before the `get_state` answer does not stop `run()`",
        "",
        "**Major** · bug · `packages/plugins/pi/src/rpc.ts:316`",
        "",
        "A crash during start-up leaves the run **hanging** instead of failing.",
        "",
        "```ts",
        "if (!openSession(st.data) || cancelled) return;",
        "```",
        "",
        "**Suggested fix**",
        "",
        "Check `fatal` before `openSession`.",
        "",
        "**Decision**",
        "",
        "Chose a guard over a rewrite because it is local.",
        "",
        "---",
        "",
        "#### 🟡 Typo",
        "",
        "**Minor** · typo · `src/a.ts:99`",
        "",
        "Spelled wrong.",
        "",
        "**Suggested fix**",
        "",
        "Rename it.",
        "",
        "---",
        "",
        "_Posted by an automated reviewer. Its findings are an agent's reading, not a verdict._",
        reviewMarkerLine,
      ].join("\n"),
    );
  });

  it("an inline comment has no path: it is on its line", () => {
    const built = buildReview({
      findings: { version: 2, summary: "s", findings: [minor, bug] },
      diff: diffIndex([{ filename: "src/a.ts", patch: "@@ -1,2 +1,2 @@\n a\n+b" }]),
      ledgerId: ID,
      redact: same,
    });
    expect(built.comments[0]!.body).toBe("#### 🟡 Typo\n\n**Minor** · typo\n\nSpelled wrong.\n\n**Suggested fix**\n\nRename it.");
    expect(built.body).toContain("_One is a note on the changed lines; the rest are below._");
  });

  it("a landed fix: the headline, a table of what it fixed, and the details folded away", () => {
    const text = buildFixPr({
      prNumber: 3,
      reviewUrl: "https://github.com/acme/app/pull/3#pullrequestreview-1",
      findings: [bug, { ...minor, title: "a|b" }],
      checks: { kind: "ci" },
      ledgerId: ID,
      redact: same,
      landed: { sha: "c".repeat(40), branch: "feature-1", opened: false },
    });
    expect(text).toContain(
      [
        "### [auto-fix]",
        "",
        "[auto-fix] added `cccccccccccc` to `feature-1` for GitHub CI to check. It fixes 2 findings from the [review](https://github.com/acme/app/pull/3#pullrequestreview-1) of #3.",
        "",
        "| Severity | Finding | Where |",
        "| --- | --- | --- |",
        "| 🟠 Major | A fatal error before the `get_state` answer does not stop `run()` | `packages/plugins/pi/src/rpc.ts:316` |",
        "| 🟡 Minor | a\\|b | `src/a.ts:2` |",
        "",
        "<details>",
        "<summary>What each finding said, and the suggested fix</summary>",
        "",
        "#### 🟠 A fatal error",
      ].join("\n"),
    );
    expect(text).toContain("Rename it.\n\n</details>\n\n**Decisions**\n- A fatal error before the `get_state` answer does not stop `run()`: Chose a guard over a rewrite because it is local.\n");
    // One finding reads in place, with no fold.
    expect(buildFixPr({ prNumber: 3, reviewUrl: null, findings: [minor], checks: { kind: "none" }, ledgerId: ID, redact: same })).not.toContain("<details>");
  });

  // #226: a head the loop may not push to gets a fix PR into it, and the reviewed PR is told why.
  it("a fix PR into a held head: the reply names the head, why, the fix PR and each finding", () => {
    const into = { branch: "v0.5.0", held: "a version branch", findings: [minor, { ...minor, title: "Second `one`", path: null, line: null }], redact: same };
    const reply = buildFixReply({ fixPrNumber: 12, draft: false, ledgerId: ID, into });
    expect(reply).toContain("[auto-fix] does not push to `v0.5.0`, this pull request's branch: it is a version branch. It opened #12 into `v0.5.0`");
    expect(reply).toContain("Merging it adds them to this pull request.");
    expect(reply).toContain("| Severity | Finding | Where |");
    expect(reply).toContain("the whole pull request");
    expect(reply).toContain(fixMarkerOf(ID));
    expect(buildFixReply({ fixPrNumber: 12, draft: true, ledgerId: ID, into })).toContain("opened #12 as a draft into `v0.5.0`");
    expect(buildFixReply({ fixPrNumber: null, draft: false, ledgerId: ID, into })).toContain("the pull request into `v0.5.0` could not be opened.");
    // A branch name is host text from GitHub: one line of inline code, no backtick breaks out.
    const odd = buildFixReply({ fixPrNumber: 12, draft: false, ledgerId: ID, into: { ...into, branch: "v1`x\nmore" } });
    expect(odd).not.toContain("v1`x");
    const body = buildFixPr({ prNumber: 1, reviewUrl: null, findings: [minor], checks: { kind: "ci" }, ledgerId: ID, redact: same, into: { branch: "v0.5.0", held: "the default branch" } });
    expect(body).toContain("This pull request goes into `v0.5.0`, the branch of #1, which is the default branch: [auto-fix] does not push to it.");
  });
});
