// A GitHub clone that was refused, in the owner's words (#627): with no token, a private or missing
// repository reads the same to git, so the line says both and how to copy a private one.
import { describe, expect, it } from "vitest";

import { cloneProblem } from "../../src/sessions/actions/github.js";

const clone = (cloneUrl: string, cloneCredentialId: string | null = null) => ({
  sourceKind: "clone" as const,
  cloneUrl,
  cloneCredentialId,
});

describe("cloneProblem", () => {
  // What git says when GitHub refuses an anonymous clone (private or missing repository), when a
  // smart-HTTP server answers 404, and when a token is refused.
  const refusals = [
    "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
    "fatal: repository 'https://github.com/acme/app.git/' not found",
    "fatal: Authentication failed for 'https://github.com/acme/app.git/'",
    "The requested URL returned error: 403",
  ];

  it("with no token: private or missing, and how to copy a private one", () => {
    for (const detail of refusals)
      expect(cloneProblem(clone("https://github.com/acme/app.git"), detail)).toBe(
        "polvo can't read acme/app: it is private or does not exist. To copy a private repository, connect GitHub first (Settings › GitHub), then add the folder again.",
      );
  });

  it("with the GitHub token: give it access to the repository", () => {
    expect(cloneProblem(clone("https://github.com/acme/app.git", "cred-1"), refusals[0]!)).toBe(
      "Your GitHub token can't read acme/app. In GitHub, give the token access to this repository (Contents: read and write), then try again.",
    );
  });

  it("names the repository of the configured fake GitHub too", () => {
    expect(
      cloneProblem(clone("http://127.0.0.1:9/git/acme/app.git"), refusals[1]!, "http://127.0.0.1:9/git"),
    ).toMatch(/^polvo can't read acme\/app: it is private/);
  });

  it("keeps git's words for anything else, and for other hosts", () => {
    expect(cloneProblem(clone("https://github.com/acme/app.git"), "fatal: early EOF")).toBe("fatal: early EOF");
    expect(cloneProblem(clone("https://gitlab.com/acme/app.git"), refusals[0]!)).toBe(refusals[0]);
  });
});
