import { z } from "zod";

const QUALITY_ISSUES = `query QualityIssues($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequest(number: $number) {
      number
      closingIssuesReferences(first: 10) {
        pageInfo { hasNextPage }
        nodes { number body createdAt repository { nameWithOwner }
          labels(first: 30) { pageInfo { hasNextPage } nodes { name } }
        }
      }
    }
  }
}`;
const qualityPage = z.object({ hasNextPage: z.boolean() });
const qualityIssues = z.object({
  errors: z.array(z.unknown()).optional(),
  data: z.object({ repository: z.object({
    nameWithOwner: z.string(),
    pullRequest: z.object({
      number: z.number(),
      closingIssuesReferences: z.object({
        pageInfo: qualityPage,
        nodes: z.array(z.object({
          number: z.number().int().positive().max(2147483647), body: z.string(), createdAt: z.string(),
          repository: z.object({ nameWithOwner: z.string() }),
          labels: z.object({ pageInfo: qualityPage, nodes: z.array(z.object({ name: z.string() })).max(30) }),
        })).max(10),
      }),
    }),
  }) }),
});

export async function limitedText(response: Response, maxBytes: number): Promise<string> {
  const body: ReadableStream<Uint8Array> | null = response.body;
  const reader = body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let result = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return result + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("GitHub's quality response exceeded its size limit.");
      }
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

type Json = <T>(method: "GET" | "POST", path: string, schema: z.ZodType<T>,
  options: { what: string; body?: unknown; maxBytes?: number }) => Promise<{ data: T }>;
type Pages = <T>(path: string, schema: z.ZodType<T>, options: { maxPages: number; what: string; maxBytes: number }) =>
  Promise<{ items: T[]; truncated: boolean }>;

const patchFile = z.object({
  filename: z.string().min(1).max(1024),
  patch: z.string().optional(),
  status: z.string(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});

export function qualityReads<P>(json: Json, pages: Pages, pull: z.ZodType<P>, repoPath: (repo: string) => string) {
  return {
    async mergeFiles(fullName: string, base: string, head: string) {
      const file = z.object({
        filename: z.string(),
        previous_filename: z.string().optional(),
        status: z.enum(["added", "modified", "removed", "renamed", "changed"]),
      });
      const comparison = z.object({
        merge_base_commit: z.object({ sha: z.string() }),
        files: z.array(file).max(300),
      });
      const range = `${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
      const { data } = await json("GET", `${repoPath(fullName)}/compare/${range}?per_page=1&page=1`, comparison, {
        what: "merged files", maxBytes: 2 * 1024 * 1024,
      });
      return data.merge_base_commit.sha === base && data.files.length < 300 ? data.files : null;
    },
    async sourceFile(fullName: string, sha: string, path: string) {
      const file = z.object({
        encoding: z.literal("base64"),
        type: z.literal("file"),
        path: z.string(),
        size: z.number().int().nonnegative().max(96 * 1024),
        content: z.string(),
      });
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const { data } = await json("GET", `${repoPath(fullName)}/contents/${encoded}?ref=${encodeURIComponent(sha)}`, file, {
        what: "merged source file", maxBytes: 160 * 1024,
      });
      const content = Buffer.from(data.content, "base64");
      return data.path === path && content.length === data.size ? content.toString("utf8") : null;
    },
    async mergeParents(fullName: string, sha: string) {
      const commit = z.object({ sha: z.string(), parents: z.array(z.object({ sha: z.string() })).min(1).max(16) });
      const { data } = await json("GET", `${repoPath(fullName)}/commits/${encodeURIComponent(sha)}?per_page=1&page=1`, commit, {
        what: "merge commit", maxBytes: 1024 * 1024,
      });
      return data.sha === sha ? data.parents.map((parent) => parent.sha) : null;
    },
    qualityPull: async (fullName: string, n: number) =>
      (await json("GET", `${repoPath(fullName)}/pulls/${n}`, pull, { what: "merged pull request", maxBytes: 512 * 1024 })).data,
    qualityFiles: (fullName: string, n: number) =>
      pages(`${repoPath(fullName)}/pulls/${n}/files`, patchFile, { maxPages: 3, maxBytes: 1024 * 1024, what: `the files of ${fullName}#${n}` }),
    commitPulls: (fullName: string, sha: string) =>
      pages(`${repoPath(fullName)}/commits/${encodeURIComponent(sha)}/pulls`, pull, { maxPages: 1, maxBytes: 512 * 1024, what: "pull requests for a commit" }),
    async linkedIssues(fullName: string, number: number) {
      const [owner, name] = fullName.split("/");
      const { data } = await json("POST", "/graphql", qualityIssues, {
        what: "issues closed by the pull request",
        maxBytes: 512 * 1024,
        body: { query: QUALITY_ISSUES, variables: { owner, name, number } },
      });
      const repo = data.data.repository;
      const linked = repo.pullRequest.closingIssuesReferences;
      if (data.errors?.length || repo.nameWithOwner.toLowerCase() !== fullName.toLowerCase() ||
          repo.pullRequest.number !== number || linked.pageInfo.hasNextPage ||
          linked.nodes.some((item) => item.labels.pageInfo.hasNextPage)) return null;
      return linked.nodes.filter((item) => item.labels.nodes.some((tag) => tag.name.toLowerCase() === "bug"));
    },
  };
}
