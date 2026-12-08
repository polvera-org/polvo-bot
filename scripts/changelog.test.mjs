// node --test scripts/changelog.test.mjs
// The changelog from per-PR entries (changelog.mjs, #415): parsing an entry, the checks on
// changes/, the rule on CHANGELOG.md edits (against a real git base), preview, release, and that
// releasing today's 0.5.0 entries gives the sections the old "Unreleased" block had.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  changelogRefusal,
  check,
  parseFragment,
  preview,
  readSections,
  release,
  renderEntry,
} from "./changelog.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "changelog.mjs");
const FIXTURE = path.join(HERE, "fixtures", "changelog");
const tmp = mkdtempSync(path.join(tmpdir(), "changelog-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const README = `# Changelog entries

## Sections

- \`Server install\`: installing.
- \`Agents\`: agents.
- \`Fixes\`: fixes.
`;
const HISTORY = "# Changelog\n\n## 0.4.0 (2026-12-07)\n\n### Agents\n\n- Old entry.\n";

let n = 0;
/** A folder with changes/README.md, CHANGELOG.md and the given entries. */
function repo(entries = {}, { changelog = HISTORY, readme = README } = {}) {
  const root = path.join(tmp, `r${++n}`);
  mkdirSync(path.join(root, "changes"), { recursive: true });
  writeFileSync(path.join(root, "changes", "README.md"), readme);
  writeFileSync(path.join(root, "CHANGELOG.md"), changelog);
  for (const [name, text] of Object.entries(entries)) {
    writeFileSync(path.join(root, "changes", name), text);
  }
  return root;
}

const entry = (section, body, issues) =>
  `---\nsection: ${section}\n${issues ? `issues: ${issues}\n` : ""}---\n${body}\n`;

const git = (root, ...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** `repo(...)` as a git repository with one commit on `base`, then on branch `work`. */
function gitRepo(entries, opts) {
  const root = repo(entries, opts);
  git(root, "init", "-q", "-b", "base");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "t");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  git(root, "switch", "-qc", "work");
  return root;
}

describe("parseFragment", () => {
  const sections = ["Server install", "Agents"];

  test("section, issues and the text", () => {
    const text =
      "---\nsection: Agents   # a heading\nissues: [402, #359]\n---\n\n**Bold.** Text\nmore.\n\n";
    assert.deepEqual(parseFragment(text, sections), {
      entry: { section: "Agents", issues: [402, 359], body: "**Bold.** Text\nmore." },
      errors: [],
    });
  });

  test("issues may be left out, or empty; CRLF reads as LF", () => {
    assert.deepEqual(parseFragment("---\r\nsection: Agents\r\n---\r\nText.\r\n", sections).entry, {
      section: "Agents",
      issues: [],
      body: "Text.",
    });
    assert.deepEqual(parseFragment(entry("Agents", "Text.", "[]"), sections).entry.issues, []);
  });

  const refused = [
    ["no front matter", "Text.\n", /starts with a `---` front matter/],
    ["front matter never closed", "---\nsection: Agents\nText.\n", /front matter never ends/],
    ["no section", "---\nissues: [1]\n---\nText.\n", /no `section`/],
    ["a section not in the list", entry("Chat", "Text."), /section "Chat" is not one of/],
    ["a section in the wrong case", entry("agents", "Text."), /section "agents" is not one of/],
    ["an unknown key", "---\nsection: Agents\ntitle: x\n---\nText.\n", /unknown key `title`/],
    ["a key twice", "---\nsection: Agents\nsection: Agents\n---\nText.\n", /`section` twice/],
    ["a line that is no key", "---\nsection: Agents\njust words\n---\nText.\n", /not `key: value`/],
    ["issues not a list", entry("Agents", "Text.", "402"), /issues.*\[402\]/],
    ["an issue that is no number", entry("Agents", "Text.", "[40a]"), /issues.*\[402\]/],
    ["an issue twice", entry("Agents", "Text.", "[4, 4]"), /#4 twice/],
    ["an empty text", entry("Agents", ""), /no text/],
    ["a blank line in the text", entry("Agents", "One.\n\nTwo."), /one paragraph/],
    ["a leading list marker", entry("Agents", "- **Bold.** Text."), /without the leading/],
    ["a leading heading", entry("Agents", "### Agents"), /without the leading/],
    [
      "the issue in the text too",
      entry("Agents", "Text (#402).", "[402]"),
      /\(#402\) is in the text/,
    ],
    [
      "the issue in the middle of a list in the text",
      entry("Agents", "Text (#1, #402, #3).", "[402]"),
      /\(#402\) is in the text/,
    ],
  ];

  test("an issue number that only begins another in the text is no repeat", () => {
    for (const body of ["Text (#345).", "Text (#340, #1).", "Text (#1, #345)."]) {
      const { entry: e, errors } = parseFragment(entry("Agents", body, "[34]"), sections);
      assert.deepEqual(errors, [], body);
      assert.deepEqual(e.issues, [34]);
    }
  });
  for (const [what, text, why] of refused) {
    test(`refused: ${what}`, () => {
      const { entry: e, errors } = parseFragment(text, sections);
      assert.equal(e, null);
      assert.ok(
        errors.some((x) => why.test(x)),
        `${JSON.stringify(errors)} has no ${why}`,
      );
    });
  }
});

describe("renderEntry", () => {
  test("a bullet, the rest indented by two", () => {
    assert.equal(renderEntry({ body: "One\ntwo.", issues: [] }), "- One\n  two.");
  });

  test("issues go before the final full stop, joined", () => {
    assert.equal(renderEntry({ body: "Text.", issues: [344, 313] }), "- Text (#344, #313).");
    assert.equal(renderEntry({ body: "Text", issues: [5] }), "- Text (#5)");
  });

  test("a last line the issues push over 100 columns wraps at a space", () => {
    const words = "word ".repeat(19).trim(); // 94 characters
    const out = renderEntry({ body: `${words}.`, issues: [415] });
    for (const line of out.split("\n")) assert.ok(line.length <= 100, line);
    assert.equal(out, `- ${words}\n  (#415).`);
  });
});

describe("readSections", () => {
  test("the backticked names under ## Sections, in order", () => {
    assert.deepEqual(readSections(README), ["Server install", "Agents", "Fixes"]);
  });

  test("this repository's list holds every section today's 0.5.0 entries use", () => {
    const real = readSections(readFileSync(path.join(HERE, "..", "changes", "README.md"), "utf8"));
    for (const s of [
      "Server install",
      "Agents",
      "Contributing",
      "Fixes",
      "Review loop",
      "Work loop",
    ])
      assert.ok(real.includes(s), s);
  });

  test("no list: an error", () => {
    assert.throws(() => readSections("# Changelog entries\n"), /no sections/);
  });
});

describe("check: the entries", () => {
  test("good entries pass; README.md is not an entry", () => {
    const root = repo({ "415-a.md": entry("Agents", "Text.", "[415]") });
    const r = check({ root, base: null });
    assert.deepEqual(r.errors, []);
    assert.equal(r.entries, 1);
  });

  test("a bad entry fails, named by its file", () => {
    const root = repo({ "415-a.md": entry("Chat", "Text.") });
    const r = check({ root, base: null });
    assert.match(r.errors.join("\n"), /changes\/415-a\.md: section "Chat"/);
  });

  test("file names: <number>-<slug>.md, nothing else in changes/", () => {
    const root = repo({
      "notes.md": entry("Agents", "Text."),
      "415-Big_Name.md": entry("Agents", "Text."),
      "415-ok.txt": "x",
    });
    mkdirSync(path.join(root, "changes", "sub"));
    const errors = check({ root, base: null }).errors.join("\n");
    assert.match(errors, /changes\/notes\.md: name it <issue>-<short-slug>\.md/);
    assert.match(errors, /changes\/415-Big_Name\.md: name it/);
    assert.match(errors, /changes\/415-ok\.txt: name it/);
    assert.match(errors, /changes\/sub: name it/);
  });

  test("no changes/README.md: an error, not a crash", () => {
    const root = repo();
    rmSync(path.join(root, "changes", "README.md"));
    assert.match(check({ root, base: null }).errors.join("\n"), /changes\/README\.md/);
  });

  test("CHANGELOG.md with an Unreleased block: refused (entries go in changes/)", () => {
    const root = repo(
      {},
      { changelog: `# Changelog\n\n## Unreleased\n\n- x\n\n${HISTORY.slice(13)}` },
    );
    assert.match(check({ root, base: null }).errors.join("\n"), /Unreleased/);
  });
});

describe("check: CHANGELOG.md edits against the base", () => {
  test("no base (a shallow clone, or no git): the entries only, and it says so", () => {
    const root = repo({ "415-a.md": entry("Agents", "Text.") });
    const r = check({ root });
    assert.deepEqual(r.errors, []);
    assert.match(r.note, /CHANGELOG\.md not compared: not a git checkout/);
  });

  test("a shallow clone (CI's static job): the entries only, even with a sneaked-in line", () => {
    const source = gitRepo();
    writeFileSync(path.join(source, "CHANGELOG.md"), HISTORY + "- Sneaked in.\n");
    git(source, "commit", "-qam", "edit");
    const root = path.join(tmp, `shallow${++n}`);
    git(
      tmp,
      "-c",
      "protocol.file.allow=always",
      "clone",
      "-q",
      "--depth",
      "1",
      "--branch",
      "work",
      `file://${source}`,
      root,
    );
    const r = check({ root });
    assert.deepEqual(r.errors, []);
    assert.match(r.note, /CHANGELOG\.md not compared: a shallow clone has no base/);
    // CI does not enforce the rule (#415 accepted local-only): the note says where it is enforced.
    assert.match(r.note, /pnpm lint:root/);
  });

  test("a line added to CHANGELOG.md outside a release: refused", () => {
    const root = gitRepo();
    writeFileSync(path.join(root, "CHANGELOG.md"), HISTORY + "- Sneaked in.\n");
    const r = check({ root, base: "base" });
    assert.match(
      r.errors.join("\n"),
      /CHANGELOG\.md gains lines outside a release[\s\S]*Sneaked in/,
    );
    assert.match(r.errors.join("\n"), /changes\//);
  });

  test("a root reached through a symlink (macOS's tmpdir) is still compared", () => {
    const real = gitRepo();
    const root = path.join(tmp, `link${++n}`);
    symlinkSync(real, root, "dir");
    writeFileSync(path.join(root, "CHANGELOG.md"), HISTORY + "- Sneaked in.\n");
    const r = check({ root, base: "base" });
    assert.match(r.errors.join("\n"), /CHANGELOG\.md gains lines outside a release/);
    assert.match(r.note, /compared with base/);
  });

  test("uncommitted and committed edits both count", () => {
    const root = gitRepo();
    writeFileSync(path.join(root, "CHANGELOG.md"), HISTORY + "- Sneaked in.\n");
    git(root, "commit", "-qam", "edit");
    assert.equal(check({ root, base: "base" }).errors.length, 1);
  });

  test("lines only removed (moving an Unreleased block to changes/): allowed", () => {
    const old = `# Changelog\n\n## Unreleased\n\n- x\n\n${HISTORY.slice(13)}`;
    const root = gitRepo({}, { changelog: old });
    writeFileSync(path.join(root, "CHANGELOG.md"), HISTORY);
    writeFileSync(path.join(root, "changes", "1-x.md"), entry("Agents", "x"));
    assert.deepEqual(check({ root, base: "base" }).errors, []);
  });

  test("a release (a new `## <version> (<date>)` section) may add lines anywhere", () => {
    const root = gitRepo({ "415-a.md": entry("Agents", "New.", "[415]") });
    release({ root, version: "0.5.0", date: "2026-12-31" });
    const text = readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
    writeFileSync(
      path.join(root, "CHANGELOG.md"),
      text.replace("- Old entry.", "- Old entry, fixed."),
    );
    const r = check({ root, base: "base" });
    assert.deepEqual(r.errors, []);
    assert.match(r.note, /compared with base/);
  });

  test("a version heading the base already has is no release", () => {
    const root = gitRepo();
    writeFileSync(
      path.join(root, "CHANGELOG.md"),
      HISTORY.replace("- Old entry.", "## 0.4.0 (2026-12-07)\n- x"),
    );
    assert.equal(check({ root, base: "base" }).errors.length, 1);
  });

  test("--release allows the edit", () => {
    const root = gitRepo();
    writeFileSync(path.join(root, "CHANGELOG.md"), HISTORY + "- Fixed typo.\n");
    assert.deepEqual(check({ root, base: "base", release: true }).errors, []);
  });

  test("a base that does not resolve: an error, not a silent pass", () => {
    const root = gitRepo();
    assert.match(check({ root, base: "nope" }).errors.join("\n"), /nope/);
  });
});

describe("changelogRefusal", () => {
  test("added lines only matter; a release heading new to the base allows them", () => {
    const diff =
      "--- a/CHANGELOG.md\n+++ b/CHANGELOG.md\n@@ -1 +1,2 @@\n-gone\n+## 1.0.0 (2026-01-01)\n";
    assert.equal(changelogRefusal({ diff, baseText: "" }), null);
    assert.equal(changelogRefusal({ diff, baseText: "## 1.0.0 (2026-01-01)\n" }) !== null, true);
    assert.equal(changelogRefusal({ diff: "-gone\n", baseText: "" }), null);
  });
});

describe("preview", () => {
  test("the notes the next release would write, sections in the README's order", () => {
    const root = repo({
      "9-fix.md": entry("Fixes", "Fixed.", "[9]"),
      "20-b.md": entry("Agents", "Second."),
      "3-a.md": entry("Agents", "First."),
    });
    assert.equal(
      preview({ root }),
      "### Agents\n\n- First.\n- Second.\n\n### Fixes\n\n- Fixed (#9).\n",
    );
    assert.equal(readdirSync(path.join(root, "changes")).length, 4, "preview deletes nothing");
  });

  test("no entries: says so", () => {
    assert.equal(preview({ root: repo() }), "");
  });
});

describe("release", () => {
  test("writes the version at the top, deletes the entries, returns the notes", () => {
    const root = repo({ "1-a.md": entry("Agents", "A."), "2-b.md": entry("Server install", "B.") });
    const notes = release({ root, version: "0.5.0", date: "2026-12-31" });
    assert.equal(notes, "### Server install\n\n- B.\n\n### Agents\n\n- A.\n");
    assert.equal(
      readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
      `# Changelog\n\n## 0.5.0 (2026-12-31)\n\n${notes}\n## 0.4.0 (2026-12-07)\n\n### Agents\n\n- Old entry.\n`,
    );
    assert.deepEqual(readdirSync(path.join(root, "changes")), ["README.md"]);
  });

  test("refuses, changing nothing: no entries, a bad entry, a version already there, a bad date", () => {
    const cases = [
      [repo(), "0.5.0", "2026-12-31", /no entries/],
      [repo({ "1-a.md": entry("Chat", "A.") }), "0.5.0", "2026-12-31", /section "Chat"/],
      [repo({ "1-a.md": entry("Agents", "A.") }), "0.4.0", "2026-12-31", /0\.4\.0 is already/],
      [repo({ "1-a.md": entry("Agents", "A.") }), "v0.5.0", "2026-12-31", /version/],
      [repo({ "1-a.md": entry("Agents", "A.") }), "0.5.0", "2026-02-30", /date/],
    ];
    for (const [root, version, date, why] of cases) {
      const before = readdirSync(path.join(root, "changes"));
      assert.throws(() => release({ root, version, date }), why);
      assert.equal(readFileSync(path.join(root, "CHANGELOG.md"), "utf8"), HISTORY);
      assert.deepEqual(readdirSync(path.join(root, "changes")), before);
    }
  });

  test("a pre-release version is a version", () => {
    const root = repo({ "1-a.md": entry("Agents", "A.") });
    release({ root, version: "0.5.0-rc.1", date: "2026-12-31" });
    assert.match(
      readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
      /^## 0\.5\.0-rc\.1 \(2026-12-31\)$/m,
    );
  });
});

describe("the command", () => {
  const run = (root, ...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      env: { ...process.env, CHANGELOG_ROOT: root, POLVO_BASE_BRANCH: "" },
    });

  test("release prints the notes on stdout; the date defaults to today", () => {
    const root = repo({ "1-a.md": entry("Agents", "A.") });
    const r = run(root, "release", "0.5.0");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "### Agents\n\n- A.\n");
    const today = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD, local
    assert.match(
      readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
      new RegExp(`## 0\\.5\\.0 \\(${today}\\)`),
    );
  });

  test("check exits 1 on a bad entry, 0 on good ones; a bad command exits 2", () => {
    assert.equal(run(repo({ "1-a.md": entry("Chat", "A.") }), "check").status, 1);
    const ok = run(repo({ "1-a.md": entry("Agents", "A.") }), "check");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /1 entry in changes\//);
    assert.equal(run(repo(), "frobnicate").status, 2);
    assert.equal(run(repo(), "release").status, 2);
  });
});

describe("migration: today's 0.5.0 entries", () => {
  /** "### Section" -> its bullets, each a string of its lines; repeated headings merged. */
  function sectionsOf(text) {
    const out = new Map();
    let cur = null;
    for (const line of text.split("\n")) {
      if (line.startsWith("## ")) continue;
      if (line.startsWith("### ")) {
        cur = line.slice(4);
        if (!out.has(cur)) out.set(cur, []);
      } else if (line.startsWith("- ")) out.get(cur).push(line);
      else if (line.startsWith("  ")) out.get(cur)[out.get(cur).length - 1] += `\n${line}`;
    }
    return out;
  }

  test("release 0.5.0 on a copy gives the old Unreleased block's sections and entries", () => {
    const root = path.join(tmp, "migration");
    cpSync(path.join(FIXTURE, "changes"), path.join(root, "changes"), { recursive: true });
    writeFileSync(path.join(root, "CHANGELOG.md"), HISTORY);
    const notes = release({ root, version: "0.5.0", date: "2026-12-31" });

    const before = sectionsOf(readFileSync(path.join(FIXTURE, "unreleased-0.5.0.md"), "utf8"));
    const after = sectionsOf(notes);
    // The same sections, each with the same entries, word for word.
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
    for (const [section, bullets] of before) {
      assert.deepEqual([...after.get(section)].sort(), [...bullets].sort(), section);
    }
    // In the README's order (the old block had "Server install" twice, and Contributing and
    // Fixes before Review loop and Work loop).
    assert.deepEqual(
      [...after.keys()],
      ["Server install", "Agents", "Review loop", "Work loop", "Contributing", "Fixes"],
    );
    assert.equal(
      readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
      `# Changelog\n\n## 0.5.0 (2026-12-31)\n\n${notes}\n${HISTORY.slice("# Changelog\n\n".length)}`,
    );
    assert.equal(existsSync(path.join(root, "changes", "345-pi-takes-the-computer.md")), false);
  });
});
