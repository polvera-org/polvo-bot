// Contract G8: a fix PR can open as a draft, against a GitHub API stand-in named by owner/repo.
import { describe, expect, test } from "vitest";

import { createWorkspaces } from "../src/index.js";

describe("openPr", () => {
  test("draft and an explicit repository reach the API body and path", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const ws = createWorkspaces({
      fetch: (url, init) => {
        calls.push({ url, body: JSON.parse(init?.body ?? "null") });
        return Promise.resolve(
          new Response(JSON.stringify({ html_url: "https://gh.test/acme/app/pull/9", number: 9 }), {
            status: 201,
          }),
        );
      },
    });
    const pr = await ws.openPr(
      {
        remoteUrl: "/srv/fake/acme/app.git",
        base: "feature",
        branch: "agent/fix-1-abc",
        title: "Fix",
        body: "b",
        token: "t",
        draft: true,
        repo: { owner: "acme", repo: "app" },
      },
      { apiBase: "http://127.0.0.1:4555" },
    );
    expect(pr).toMatchObject({ url: "https://gh.test/acme/app/pull/9", number: 9 });
    expect(calls[0]!.url).toBe("http://127.0.0.1:4555/repos/acme/app/pulls");
    expect(calls[0]!.body).toMatchObject({ draft: true, head: "agent/fix-1-abc", base: "feature" });
  });
});
