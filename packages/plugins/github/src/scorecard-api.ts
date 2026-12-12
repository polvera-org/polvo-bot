import { githubFullName, gitSha } from "@polvo/shared";
import { z } from "zod";

const date = z.iso.datetime({ offset: true });
const number = z.number().int().positive().max(2_147_483_647);
const ref = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\s\p{Cc}]+$/u);
const repository = z.object({ full_name: githubFullName });
const pull = z.object({
  number,
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  merged_at: date.nullable(),
  created_at: date,
  merge_commit_sha: gitSha.nullish(),
  commits: z.number().int().positive().nullish().catch(null),
  base: z.object({ repo: repository }),
  head: z.object({ repo: repository, ref, sha: gitSha }),
});
const commit = z.object({
  sha: gitSha,
  parents: z.array(z.object({ sha: gitSha })).max(16),
  commit: z.object({ committer: z.object({ date }) }),
});
const pageInfo = z.object({ hasNextPage: z.boolean() });
const size = z.enum(["S", "M", "L"]);
const projects = z.object({
  errors: z.array(z.unknown()).optional(),
  data: z.object({
    repository: z.object({
      nameWithOwner: githubFullName,
      pullRequest: z.object({
        number,
        closingIssuesReferences: z.object({
          pageInfo,
          nodes: z
            .array(
              z.object({
                id: z.string().min(1),
                projectItems: z.object({
                  pageInfo,
                  nodes: z
                    .array(
                      z.object({
                        project: z.object({ id: z.string() }),
                        fieldValueByName: z.object({ name: z.string().optional() }).nullable(),
                      }),
                    )
                    .max(20),
                }),
              }),
            )
            .max(2),
        }),
      }),
    }),
  }),
});

const SIZE_QUERY = `query ScorecardSize($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequest(number: $number) {
      number
      closingIssuesReferences(first: 2) {
        pageInfo { hasNextPage }
        nodes {
          id
          projectItems(first: 20) {
            pageInfo { hasNextPage }
            nodes {
              project { id }
              fieldValueByName(name: "Size") {
                ... on ProjectV2ItemFieldSingleSelectValue { name }
              }
            }
          }
        }
      }
    }
  }
}`;

type Json = <T>(
  method: "GET" | "POST",
  path: string,
  schema: z.ZodType<T>,
  opts: { body?: unknown; what: string; maxBytes: number },
) => Promise<{ data: T; headers: Headers }>;

export const scorecardCandidate = z.object({
  repo: githubFullName,
  number,
  headRepo: githubFullName,
  headRef: ref,
});

export function scorecardReads(json: Json, repoPath: (repo: string) => string) {
  return {
    scorecardPull: async (repo: string, n: number) =>
      (
        await json("GET", `${repoPath(repo)}/pulls/${n}`, pull, {
          what: "scorecard pull request",
          maxBytes: 512 * 1024,
        })
      ).data,
    scorecardCommitPage: async (repo: string, n: number, page: number) => {
      const { data, headers } = await json(
        "GET",
        `${repoPath(repo)}/pulls/${n}/commits?per_page=100&page=${page}`,
        z.array(commit).max(100),
        {
          what: "scorecard pull request commits",
          maxBytes: 2 * 1024 * 1024,
        },
      );
      return { commits: data, more: /rel="next"/.test(headers.get("link") ?? "") };
    },
    async scorecardSize(
      repo: string,
      n: number,
      projectId: string,
    ): Promise<ScorecardFact<ScorecardSize>> {
      const [owner, name] = repo.split("/");
      const { data } = await json("POST", "/graphql", projects, {
        what: "scorecard closing issue project Size",
        maxBytes: 256 * 1024,
        body: { query: SIZE_QUERY, variables: { owner, name, number: n } },
      });
      const r = data.data.repository;
      if (
        data.errors?.length ||
        r.nameWithOwner.toLowerCase() !== repo ||
        r.pullRequest.number !== n
      )
        return { status: "unknown" };
      const issues = r.pullRequest.closingIssuesReferences;
      if (issues.pageInfo.hasNextPage) return { status: "incomplete", reason: "truncated" };
      if (issues.nodes.length !== 1) return { status: "unknown" };
      const items = issues.nodes[0]!.projectItems;
      if (items.pageInfo.hasNextPage) return { status: "incomplete", reason: "truncated" };
      const matches = items.nodes.filter((item) => item.project.id === projectId);
      const value =
        matches.length === 1 ? size.safeParse(matches[0]?.fieldValueByName?.name) : null;
      return value?.success ? { status: "verified", value: value.data } : { status: "unknown" };
    },
  };
}

export type ScorecardCandidate = z.infer<typeof scorecardCandidate>;
export type ScorecardSize = z.infer<typeof size>;
export type ScorecardBound = "budget" | "cancelled" | "deadline" | "truncated";
export type ScorecardIncomplete = { status: "incomplete"; reason: ScorecardBound };
export type ScorecardFact<T> =
  { status: "verified"; value: T } | { status: "unknown" } | ScorecardIncomplete;
export type ScorecardCommit = z.infer<typeof commit>;
