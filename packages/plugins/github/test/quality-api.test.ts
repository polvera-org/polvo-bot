import { expect, it, vi } from "vitest";

import { createGithubApi } from "../src/api.js";
import { githubEnv } from "../src/env.js";

const asUrl = (value: Parameters<typeof globalThis.fetch>[0]) =>
  value instanceof URL ? value : new URL(typeof value === "string" ? value : value.url);

it("bounds PR patch pagination and reports incomplete results", async () => {
  const fakeFetch = vi.fn((input: Parameters<typeof globalThis.fetch>[0]) => {
    const request = asUrl(input);
    const page = Number(request.searchParams.get("page"));
    return Promise.resolve(Response.json([{ filename: `file-${page}.ts`, status: "modified", patch: "+line", additions: 1, deletions: 0 }], {
      headers: { link: '<https://example.invalid/next>; rel="next"' },
    }));
  });
  const api = createGithubApi({ env: githubEnv({}), token: "fixture", fetch: fakeFetch });
  const files = await api.qualityFiles("acme/app", 7);
  expect(files).toMatchObject({ truncated: true, items: [
    { filename: "file-1.ts" }, { filename: "file-2.ts" }, { filename: "file-3.ts" },
  ] });
  expect(fakeFetch).toHaveBeenCalledTimes(3);
  expect(fakeFetch.mock.calls.every(([url]) => asUrl(url).host === "api.github.com")).toBe(true);
});

it("rejects a GitHub response beyond the byte cap", async () => {
  const fetch = () => Promise.resolve(new Response("x".repeat(512 * 1024 + 1)));
  const api = createGithubApi({ env: githubEnv({}), token: "fixture", fetch });
  await expect(api.qualityPull("acme/app", 7)).rejects.toThrow("size limit");
});
