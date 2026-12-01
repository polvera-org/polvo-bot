// A terminal call's command, laid out one statement per line for reading (`layoutCommand`).
// Display only: whatever it does, the words of the command are the same, in the same order.
import { describe, expect, it } from "vitest";

import { layoutCommand } from "../src/routes/chat/command";

/** The same command, whitespace aside. */
const same = (a: string, b: string) =>
  expect(a.replace(/\s+/g, " ").trim()).toBe(b.replace(/\s+/g, " ").trim());

describe("laying a command out", () => {
  it("cuts the owner's real command into its statements, the loop's body set in", () => {
    const command =
      "gh pr ready 96 && for i in $(seq 1 50); do sleep 10; r=$(gh run list --branch polvo/ori-427a55 --limit 3 --json databaseId,status,conclusion,headSha,name); echo \"$r\" | grep -q '\"status\":\"completed\",\"' || true; done";
    const shown = layoutCommand(command);
    expect(shown.split("\n")).toEqual([
      "gh pr ready 96 &&",
      "for i in $(seq 1 50); do",
      "  sleep 10;",
      "  r=$(gh run list --branch polvo/ori-427a55 --limit 3 --json databaseId,status,conclusion,headSha,name);",
      "  echo \"$r\" | grep -q '\"status\":\"completed\",\"' ||",
      "  true;",
      "done",
    ]);
    same(shown, command);
  });

  it("leaves a one-statement command as it is", () => {
    for (const c of ["pnpm test", "echo 'a; b && c'", "ls | grep x", "sleep 1 &"])
      expect(layoutCommand(c)).toBe(c);
  });

  it("never cuts inside quotes, $( ), ( ), ${ }, [[ ]] or backticks", () => {
    expect(layoutCommand(`echo "a; b" && echo 'c || d'`)).toBe(`echo "a; b" &&\necho 'c || d'`);
    expect(layoutCommand("x=$(a; b && c) && y")).toBe("x=$(a; b && c) &&\ny");
    expect(layoutCommand("(cd web && make); ls")).toBe("(cd web && make);\nls");
    expect(layoutCommand("echo ${x:-a;b}; ls")).toBe("echo ${x:-a;b};\nls");
    expect(layoutCommand("[[ -n $x && -z $y ]] && echo ok")).toBe("[[ -n $x && -z $y ]] &&\necho ok");
    expect(layoutCommand("echo `a; b` || c")).toBe("echo `a; b` ||\nc");
    expect(layoutCommand(`echo "$(a "b; c")"; d`)).toBe(`echo "$(a "b; c")";\nd`);
    expect(layoutCommand("echo a\\;b && c")).toBe("echo a\\;b &&\nc");
  });

  it("sets an if's branches in, else on its own line", () => {
    const command = "if test -f x; then cat x; else echo none; fi";
    const shown = layoutCommand(command);
    expect(shown.split("\n")).toEqual(["if test -f x; then", "  cat x;", "else", "  echo none;", "fi"]);
    same(shown, command);
  });

  it("shows the command whole when it cannot be sure", () => {
    for (const c of [
      "cat <<EOF > x; echo done",
      "cat <<<'a; b'; ls",
      "case $x in a) echo a;; b) echo b;; esac",
      "ls; # a comment; rm -rf x",
      'echo "never closed; ls',
      "echo $(never closed; ls",
      "a ;; b",
      "a; ; b",
      "first line\nsecond; line",
      "cmd >&& x",
    ])
      expect(layoutCommand(c)).toBe(c);
  });

  it("keeps a closing statement at the edge, and a trailing ; on its line", () => {
    expect(layoutCommand("a; b;")).toBe("a;\nb;");
    expect(layoutCommand("a   &&   b")).toBe("a &&\nb");
  });
});
