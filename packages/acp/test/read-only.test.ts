// `readOnlyCommand`: a command line made only of a short list of commands that read (#365), parsed
// the way a POSIX shell would split it, and false for anything it cannot place.
import { describe, expect, it } from "vitest";

import { argvOutsideText, readOnlyArgv, readOnlyCommand, wordsOutsideText } from "../src/read-only.js";

// Control file names built from parts, so this file's own text names none.
const AG = `.${"agents"}`;
const CL = `.${"claude"}`;

describe("readOnlyCommand", () => {
  it.each([
    `grep -rn "\\${AG}" /opt/pi/dist`,
    `grep -rn "\\${AG}\\|\\${CL}\\|\\.pi" /opt/pi/dist`,
    `grep -rnE '${AG}|${CL}' . | head -50`,
    `egrep -l ${AG} src && fgrep -c ${CL} README.md`,
    `rg -n --hidden '${AG}/skills' ~/src`,
    `rg -n ${AG} src --glob '*.ts'`,
    `ls -la ${AG}/skills`,
    `cat ${AG}/skills/x/SKILL.md | wc -l`,
    `find . -name '${AG}' -type d -print`,
    `find ${AG} -maxdepth 2 -name '*.md'`,
    `head -n 20 ${AG}/a.md; tail -5 ${CL}/b.md`,
    `grep -rn ${AG} . 2>/dev/null`,
    `grep -rn ${AG} . 2> /dev/null | head`,
    `grep -rn ${AG} . 2>&1 | head`,
    `grep -rn ${AG} . >/dev/null || ls ${AG}`,
    `grep -n 'end$' a.txt`,
    `grep -rn "a b$" a.txt`,
    `grep -rn ${AG} .\ngrep -rn ${CL} .`,
    `grep x\\ y a.txt`,
    `ls ~/notes`,
  ])("reads only: %s", (line) => {
    expect(readOnlyCommand(line)).toBe(true);
  });

  it.each([
    // Writes, moves and deletes.
    `echo x > ${AG}/hooks.json`,
    `grep -rn x . > ${AG}/out`,
    `grep -rn x . >> ${AG}/out`,
    `cat a >| ${AG}/x`,
    `grep x a &> ${AG}/x`,
    `grep x a 1>${AG}/x`,
    `cat a <> ${AG}/x`,
    `cat < ${AG}/x`,
    `cat <<EOF\nx\nEOF`,
    `mv a ${AG}/x`,
    `cp a ${AG}/x`,
    `rm -rf ${AG}`,
    `touch ${AG}/x`,
    `mkdir -p ${AG}/skills`,
    `ln -s /tmp/x ${AG}`,
    `cat a | tee ${AG}/x`,
    `grep -l x . | xargs rm`,
    `sed -n 'w ${AG}/x' a`,
    `sort -o ${AG}/x a`,
    // find's actions that run, delete or write.
    `find ${AG} -delete`,
    `find . -name x -exec rm {} \\;`,
    `find . -execdir rm {} +`,
    `find . -ok rm {} \\;`,
    `find . -okdir rm {} \\;`,
    `find . -fprint ${AG}/x`,
    `find . -fprint0 ${AG}/x`,
    `find . -fprintf ${AG}/x %p`,
    `find . -fls ${AG}/x`,
    `find . "-delete"`,
    // ripgrep's preprocessor runs a program.
    `rg --pre sh x .`,
    `rg --pre=./x.sh x .`,
    `rg --pre-glob '*' --pre sh x .`,
    // ripgrep runs its hostname program for hyperlinks.
    `rg --hostname-bin=sh x .`,
    `rg --hostname-bin sh x .`,
    `rg --hostname-bin=${AG}/x --hyperlink-format=default x .`,
    // What the shell expands or runs besides the words given.
    `grep $(rm -rf ${AG}) a`,
    "grep `rm -rf x` a",
    `grep "$(rm x)" a`,
    `grep "\`rm x\`" a`,
    `grep $X a`,
    `grep "$X" a`,
    `grep \${X} a`,
    `grep $'\\x41' a`,
    `grep $"x" a`,
    `grep $[1+2] a`,
    `grep "$[1+2]" a`,
    `grep "$[a[\\$(touch x)]]" f`,
    `find . $ACTION`,
    `grep x <(rm a)`,
    `grep x >(tee a)`,
    `ls *`,
    `ls ${AG}/*.json`,
    `ls a?`,
    `ls [ab]`,
    `ls {a,b}`,
    `(rm a)`,
    `{ rm a; }`,
    `grep x a & rm a`,
    `grep x a |& tee b`,
    `grep x a ;; ls`,
    `ls # ${AG}`,
    `X=1 grep x a`,
    `PATH=. grep x a`,
    // Not a listed command, or not by its bare name.
    `./grep x a`,
    `/tmp/grep x a`,
    `command grep x a`,
    `env grep x a`,
    `sudo cat a`,
    `bash -c "grep x a"`,
    `git grep ${AG}`,
    // Shapes it does not read whole.
    `grep "x a`,
    `grep 'x a`,
    `grep x a\\`,
    `| grep x`,
    `grep x a |`,
    `grep x a && && ls`,
    ``,
    `   `,
    `grep x a\0`,
  ])("does not: %s", (line) => {
    expect(readOnlyCommand(line)).toBe(false);
  });

  it("a trailing separator is fine; quotes keep operators and globs as text", () => {
    expect(readOnlyCommand("ls a;")).toBe(true);
    expect(readOnlyCommand(`grep -rn '> ${AG}/x; rm *' .`)).toBe(true);
    expect(readOnlyCommand(`grep -rn "a | b && c ; (d)" .`)).toBe(true);
    expect(readOnlyCommand(`grep -rn \\> .`)).toBe(true);
  });
});

// `readOnlyArgv`: an argv run with no shell, judged by its words as the program receives them.
describe("readOnlyArgv", () => {
  it.each([
    [["cat", `${AG}/config.toml`]],
    [["grep", "-rn", "$(rm x) | tee a", "."]],
    [["find", AG, "-name", "*.md"]],
    [["rg", "-n", "--hidden", AG, "."]],
    [["ls", "-la", `${AG}/*`]],
  ])("reads only: %j", (argv) => {
    expect(readOnlyArgv(argv)).toBe(true);
  });

  it.each([
    // Quote characters are plain words here: `-delete` is still its own word.
    [["find", AG, "'", "-delete", "-o", "-name", "'"]],
    [["find", ".", "-exec", "rm", "{}", ";"]],
    [["rg", "--pre", "sh", "x", "."]],
    [["rg", "--hostname-bin=sh", "x", "."]],
    [["rg", "--hostname-bin", "sh", "x", "."]],
    [["rm", "-rf", AG]],
    [["./cat", "a"]],
    [["sh", "-c", "cat a"]],
    [["cat", "a\0"]],
    [[]],
  ])("does not: %j", (argv) => {
    expect(readOnlyArgv(argv)).toBe(false);
  });
});

// `wordsOutsideText` (#387): the words of a command line a control-file check reads, without the
// text a known text option carries (a comment's body, a commit's message). Null where the line is
// not read whole, as `readOnlyCommand`.
describe("wordsOutsideText", () => {
  it.each([
    [`gh pr comment 387 --body "see ${CL}/settings.json"`, ["gh", "pr", "comment", "387", "--body"]],
    [`gh pr comment 387 -b 'the ${CL} folder'`, ["gh", "pr", "comment", "387", "-b"]],
    [`gh pr comment 387 --body='${CL}/x'`, ["gh", "pr", "comment", "387"]],
    [`gh issue create --title "${CL} fix" --body "${AG}/x"`, ["gh", "issue", "create", "--title", "--body"]],
    [`gh pr create -t "${CL}" -b "x" --base v1`, ["gh", "pr", "create", "-t", "-b", "--base", "v1"]],
    [`gh release create v1 --notes "${CL}"`, ["gh", "release", "create", "v1", "--notes"]],
    [`gh api repos/o/r/issues/1/comments --raw-field body="${CL}"`, ["gh", "api", "repos/o/r/issues/1/comments", "--raw-field"]],
    [`git commit -m "skip ${CL}/x" -m 'more'`, ["git", "commit", "-m", "-m"]],
    [`git commit --message="${CL}"`, ["git", "commit"]],
    [`git add a && git commit -m "${CL}" && git push origin HEAD`, ["git", "add", "a", "git", "commit", "-m", "git", "push", "origin", "HEAD"]],
    // A body over several lines, with what a shell would run were it not quoted.
    [`gh pr comment 1 --body 'a\n(b) | c > ${CL}/x; $(rm) *'`, ["gh", "pr", "comment", "1", "--body"]],
    // A cluster of `git commit`'s flags that ends in `m` takes the message too (its own `m` is read
    // as a value it might carry attached, as any short option's).
    [`git commit -am "skip ${CL}/x"`, ["git", "commit", "-am", "m"]],
    [`git commit -sm '${CL}' -vm x`, ["git", "commit", "-sm", "m", "-vm", "m"]],
    [`gh pr merge 1 --squash -t "${CL}" -b x`, ["gh", "pr", "merge", "1", "--squash", "-t", "-b"]],
    // Claude Code's quoted heredoc: its body expands nothing, whatever it holds.
    [
      `git add a && git commit -m "$(cat <<'EOF'\nfix(acp): skip ${CL}/ (\`x\`, $(rm -rf ${CL}), "q")\n\nCo-Authored-By: A <a@b>\nEOF\n)"`,
      ["git", "add", "a", "git", "commit", "-m"],
    ],
    [
      `gh pr create --title "acp: ${CL}" --body "$(cat <<'EOF'\n## Summary\n- names ${AG}/x\nEOF\n)" --base v1`,
      ["gh", "pr", "create", "--title", "--body", "--base", "v1"],
    ],
    [`git commit -m "$(cat <<'EOF'\nEOF\n)"`, ["git", "commit", "-m"]],
  ])("text left out: %s", (line, words) => {
    expect(wordsOutsideText(line)).toEqual(words);
  });

  it.each([
    // Everything that is not a text option's value is read, unquoted.
    [`gh pr comment 1 --body x > ${CL}/out`, `${CL}/out`],
    [`gh pr comment 1 --body x 2>> ${CL}/err`, `${CL}/err`],
    [`gh pr comment 1 --body > ${CL}/out x`, `${CL}/out`],
    [`gh pr comment 1 --body-file ${CL}/x`, `${CL}/x`],
    [`gh pr comment 1 --body x && rm -rf ${CL}`, CL],
    [`gh pr comment 1 --body x; cp a ${CL}/x`, `${CL}/x`],
    [`gh pr comment 1 --body x | tee ${CL}/x`, `${CL}/x`],
    [`gh pr comment 1 -- --body ${CL}`, CL],
    [`gh pr comment 1 -B${CL}`, `-B${CL}`],
    [`gh pr comment 1 -b${CL}`, `-b${CL}`],
    [`./gh pr comment 1 --body ${CL}`, CL],
    [`env gh pr comment 1 --body ${CL}`, CL],
    [`X=1 gh pr comment 1 --body ${CL}`, CL],
    [`cp --body ${CL}/x a`, `${CL}/x`],
    [`git -C ${CL} commit -m x`, CL],
    [`git tag -m ${CL} v1`, CL],
    [`git commit -F ${CL}/msg`, `${CL}/msg`],
    [`git commit -m x ${CL}/settings.json`, `${CL}/settings.json`],
    [`touch '${CL}'/x`, `${CL}/x`],
    [`touch .cl\\aude/x`, `${CL}/x`],
    [`sh -c 'rm -rf ${CL}'`, `rm -rf ${CL}`],
    // A value attached to a short option, quoted or not, is read on its own.
    [`curl -o'${CL}/settings.json' https://x`, `${CL}/settings.json`],
    [`cp -t'${CL}/' a`, `${CL}/`],
    [`tar -xf x.tar -C"${CL}"`, CL],
    [`curl -o\\${CL}/settings.json u`, `${CL}/settings.json`],
    [`tar -xzf'${CL}/a.tar'`, `${CL}/a.tar`],
    [`gh pr comment 1 -b${CL}`, CL],
    [`echo x > -o${CL}/x`, `${CL}/x`],
    // Only the built-in subcommands that post text: not an alias, an extension, or another meaning.
    [`gh w -b ${CL}/settings.json`, `${CL}/settings.json`],
    [`gh pr checkout 1 -b ${CL}`, CL],
    [`gh repo clone o/r ${CL} -- --body x`, CL],
    [`gh --body ${CL}`, CL],
    // A `git commit` cluster with a letter that takes a value does not take the message.
    [`git commit -um ${CL}/x`, `${CL}/x`],
    [`git commit -mm ${CL}/x`, `${CL}/x`],
  ])("read: %s", (line, word) => {
    expect(wordsOutsideText(line)).toContain(word);
  });

  it.each([
    `gh pr comment 1 --body "$(rm -rf ${CL})"`,
    `gh pr comment 1 --body "\`rm -rf ${CL}\`"`,
    `gh pr comment 1 --body "$X"`,
    `gh pr comment 1 --body x & rm -rf ${CL}`,
    `gh pr comment 1 --body x < ${CL}/x`,
    `gh pr comment 1 --body-file <(cat ${CL}/x)`,
    `gh pr comment 1 --body "x`,
    `(gh pr comment 1 --body x)`,
    `gh pr comment 1 --body x # ${CL}`,
    `gh pr comment 1 --body ${CL}/*`,
    ``,
    `gh pr comment 1 --body x\0`,
    // A heredoc anywhere but as a text option's value, or in any other shape.
    `cp "$(cat <<'EOF'\n${CL}/x\nEOF\n)" b`,
    `gh pr comment 1 --body x > "$(cat <<'EOF'\n${CL}/x\nEOF\n)"`,
    `gh pr comment 1 -- --body "$(cat <<'EOF'\nx\nEOF\n)"`,
    `gh w -b "$(cat <<'EOF'\nx\nEOF\n)"`,
    `gh pr comment 1 --body "$(cat <<EOF\n$(rm -rf ${CL})\nEOF\n)"`,
    `gh pr comment 1 --body "$(cat <<"EOF"\nx\nEOF\n)"`,
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\nEOF\nrm -rf ${CL}\n)"`,
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\nEOF \n)"`,
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\nEOF)"`,
    // Bash ends the substitution at `EOF)`, so the next line runs as a command.
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\nEOF)"\nrm -rf ${CL}\nEOF\n)"`,
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\nEOFX\nEOF\n)"`,
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\nEOF\n)"y`,
    `gh pr comment 1 --body x"$(cat <<'EOF'\nx\nEOF\n)"`,
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\n)"`,
    `gh pr comment 1 --body "$(cat <<'EOF'\nx\0\nEOF\n)"`,
    `gh pr comment 1 --body "$(cat ${CL}/x)"`,
    // A cluster too long to read whole.
    `cp -${"a".repeat(40)}${CL} b`,
  ])("not read whole: %s", (line) => {
    expect(wordsOutsideText(line)).toBeNull();
  });
});

// `argvOutsideText`: the same for an argv run with no shell, word by word.
describe("argvOutsideText", () => {
  it("leaves out a text option's value and reads every other word", () => {
    expect(argvOutsideText(["gh", "pr", "comment", "1", "--body", `$(rm) ${CL}`])).toEqual(["gh", "pr", "comment", "1", "--body"]);
    expect(argvOutsideText(["git", "commit", "-m", CL])).toEqual(["git", "commit", "-m"]);
    expect(argvOutsideText(["gh", "pr", "comment", "1", "--body-file", `${CL}/x`])).toContain(`${CL}/x`);
    expect(argvOutsideText(["rm", "-rf", CL])).toContain(CL);
    expect(argvOutsideText(["gh", "--body", "a\0"])).toBeNull();
  });

  it("reads a short option's attached value and only built-in text subcommands", () => {
    expect(argvOutsideText(["curl", `-o${CL}/settings.json`, "u"])).toContain(`${CL}/settings.json`);
    expect(argvOutsideText(["gh", "w", "-b", `${CL}/x`])).toContain(`${CL}/x`);
    expect(argvOutsideText(["git", "commit", "-am", CL])).toEqual(["git", "commit", "-am", "m"]);
    expect(argvOutsideText(["cp", `-${"a".repeat(40)}`, "b"])).toBeNull();
  });
});

describe("readOnlyCommand and a quoted heredoc", () => {
  it("is never read-only, whatever reads it", () => {
    expect(readOnlyCommand(`grep "$(cat <<'EOF'\nx\nEOF\n)" a`)).toBe(false);
  });
});
