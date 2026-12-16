// A pasted GitHub repository address (#627): what polvo clones, and what it refuses.
import { describe, expect, it } from "vitest";

import { GITHUB_ADDRESS_PROBLEM, GITHUB_ADDRESS_WITH_LOGIN, readGithubAddress } from "../src/index.js";

const repo = (owner: string, name: string) => ({
  owner,
  repo: name,
  fullName: `${owner}/${name}`,
  cloneUrl: `https://github.com/${owner}/${name}.git`,
});

describe("readGithubAddress", () => {
  it.each([
    "https://github.com/polvera-org/polvo-bot",
    "https://github.com/polvera-org/polvo-bot/",
    "https://github.com/polvera-org/polvo-bot.git",
    "https://github.com/polvera-org/polvo-bot.git/",
    "  https://github.com/polvera-org/polvo-bot  ",
    "http://github.com/polvera-org/polvo-bot",
    "github.com/polvera-org/polvo-bot",
    "www.github.com/polvera-org/polvo-bot.git",
    "https://www.github.com/polvera-org/polvo-bot",
    "HTTPS://GitHub.com/polvera-org/polvo-bot",
    "git@github.com:polvera-org/polvo-bot.git",
    "git@github.com:polvera-org/polvo-bot",
    "git@github.com:polvera-org/polvo-bot/",
    "ssh://git@github.com/polvera-org/polvo-bot.git",
    "ssh://git@github.com:22/polvera-org/polvo-bot",
  ])("reads %s as the HTTPS clone address", (raw) => {
    expect(readGithubAddress(raw)).toEqual(repo("polvera-org", "polvo-bot"));
  });

  it("keeps the case and the dots of the names", () => {
    expect(readGithubAddress("https://github.com/Octo-Cat/Hello.World.js")).toEqual(
      repo("Octo-Cat", "Hello.World.js"),
    );
    expect(readGithubAddress("git@github.com:a/_x-1.git")).toEqual(repo("a", "_x-1"));
  });

  it("leaves addresses on other hosts alone (null): git reads them as they are", () => {
    for (const raw of [
      "https://gitlab.com/o/r.git",
      "git@gitlab.com:o/r.git",
      "https://notgithub.com/o/r",
      "https://github.company.com/o/r",
      "/srv/git/r.git",
      "",
    ])
      expect(readGithubAddress(raw)).toBeNull();
  });

  it.each([
    ["https://github.com/"],
    ["https://github.com"],
    ["https://github.com/only-owner"],
    ["https://github.com/o/r/tree/main"],
    ["https://github.com/o/r/pulls"],
    ["https://github.com/o/.git"],
    ["https://github.com/o/.."],
    ["https://github.com/o/."],
    ["https://github.com/../r"],
    ["https://github.com/o/%2e%2e"],
    ["https://github.com/-o/r"],
    ["https://github.com/o_o/r"],
    ["https://github.com/o/r?tab=readme"],
    ["https://github.com/o/r#readme"],
    ["https://github.com:8443/o/r"],
    ["https://github.com/o/r;rm -rf ~"],
    ["https://github.com/o/r$(id)"],
    ["https://github.com/o/r with space"],
    ["git@github.com:o"],
    ["git@github.com:/o/r"],
    ["git@github.com:o/r/x.git"],
    ["root@github.com:o/r.git"],
    ["ssh://git@github.com:2222/o/r"],
    ["ftp://github.com/o/r"],
    [`https://github.com/${"o".repeat(40)}/r`],
    [`https://github.com/o/${"r".repeat(101)}`],
  ])("refuses %s in plain words", (raw) => {
    expect(readGithubAddress(raw)).toEqual({ problem: GITHUB_ADDRESS_PROBLEM });
  });

  it("refuses an address with a login in it, without repeating it", () => {
    for (const raw of [
      "https://user:ghp_secret@github.com/o/r",
      "https://ghp_secret@github.com/o/r.git",
      "https://x-access-token:t@www.github.com/o/r",
    ]) {
      const got = readGithubAddress(raw);
      expect(got).toEqual({ problem: GITHUB_ADDRESS_WITH_LOGIN });
      expect(JSON.stringify(got)).not.toContain("secret");
    }
  });

  it("the problems say what to paste", () => {
    expect(GITHUB_ADDRESS_PROBLEM).toContain("https://github.com/owner/repo");
    expect(GITHUB_ADDRESS_WITH_LOGIN).toMatch(/login/);
  });
});
