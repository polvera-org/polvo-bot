// The automation nodes (contract §2): the `github.pull_request` trigger, and the comment, label
// and list steps made from their tools.
import { defineNode, nodeFromTool, type NodeType, type ToolDef } from "@polvo/kernel";
import { GITHUB_NODE_TYPES, githubPullRequestPayload, githubPullRequestTriggerConfig } from "@polvo/shared";

import type { Scope } from "./scope.js";
import { armPullRequest } from "./trigger.js";

/** The scope of the space the node runs in; null when the plugin is off there. */
export type ScopeOf = (spaceId: string) => Scope | null;

/** Every node type of the plugin. `tools` are the plugin's tools, by name. */
export function buildNodes(scopeOf: ScopeOf, tools: Map<string, ToolDef>): NodeType[] {
  const tool = (name: string) => {
    const t = tools.get(name);
    if (!t) throw new Error(`github: tool ${name} is missing`);
    return t;
  };
  const nodes: NodeType<never, unknown>[] = [
    defineNode({
      type: GITHUB_NODE_TYPES.pullRequest,
      kind: "trigger",
      label: "A pull request changes",
      description:
        "Checks a repository's open pull requests and starts once for each new head commit, after pushes settle. Skips polvo's own commits.",
      config: githubPullRequestTriggerConfig,
      output: githubPullRequestPayload,
      summarize: (c) => `Pull requests on ${c.repo}`,
      arm: (tctx) => {
        const s = scopeOf(tctx.space.id);
        // The node is registered only while the plugin is on, so this is a definition read on its
        // own (the plugins page, a conformance check): there is nothing to watch.
        if (!s) return Promise.resolve({ dispose: () => undefined });
        return Promise.resolve(armPullRequest(s, tctx));
      },
    }) as NodeType<never, unknown>,
    nodeFromTool(tool("github_comment"), {
      type: GITHUB_NODE_TYPES.comment,
      label: "Comment on a pull request",
    }) as NodeType<never, unknown>,
    nodeFromTool(tool("github_label"), {
      type: GITHUB_NODE_TYPES.label,
      label: "Label a pull request",
    }) as NodeType<never, unknown>,
    nodeFromTool(tool("github_list_prs"), {
      type: GITHUB_NODE_TYPES.listPrs,
      label: "List pull requests",
    }) as NodeType<never, unknown>,
  ];
  return nodes;
}
