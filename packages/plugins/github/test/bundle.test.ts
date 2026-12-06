// The bundled automations (contract §4): the three graphs validate against the plugin's node types
// once the `$param` slots are filled with a repo's default settings, every slot is a known
// parameter, and nothing installs on enable. "Review and fix issues" is wired as design §2.3–2.6
// says; the runs are the roster's Wren (reviews) and Bram (fixes), and the plugin ships no agent.
import {
  createCoreNodes,
  createScheduleHub,
  nodeTypeInfo,
  renderParams,
  validateGraph,
  withAgentIds,
  type SpaceLookup,
} from "@polvo/automations";
import type { NodeType, Registered, ToolDef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { githubAutomationParams, githubRepoSettingsDefaults, paramsOf, type GithubRepoSettings } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import {
  bundle,
  KEYS,
  reviewFixPrs,
  reviewFixPrsGraph,
  reviewPrs,
  reviewPrsGraph,
  reviewResolvePrs,
  reviewResolvePrsGraph,
} from "../src/bundle.js";
import { buildNodes } from "../src/nodes.js";
import { buildTools } from "../src/tools.js";

const AGENT = "22222222-2222-4222-8222-222222222222";

function lookup(): SpaceLookup {
  const tools = buildTools(() => null);
  const nodes = new Map<string, Registered<NodeType>>();
  for (const n of createCoreNodes({ hub: createScheduleHub({ now: () => new Date(), log: createMemoryLogger() }) }))
    nodes.set(n.type, { pluginId: "core", value: n });
  for (const n of buildNodes(() => null, new Map(tools.map((t) => [t.name, t]))))
    nodes.set(n.type, { pluginId: "github", value: n });
  const byName = new Map<string, Registered<ToolDef>>(tools.map((t) => [t.name, { pluginId: "github", value: t }]));
  return {
    nodeType: (t) => nodes.get(t),
    tool: (n) => byName.get(n),
    pluginName: (id) => (id === "github" ? "GitHub" : undefined),
    agentExists: (id) => id === AGENT,
  };
}

describe("bundle", () => {
  const params = paramsOf("acme/app", githubRepoSettingsDefaults);

  const all: GithubRepoSettings = {
    ...githubRepoSettingsDefaults,
    autoReview: true,
    autoFix: true,
    fixMode: "all",
    checks: ["pnpm test"],
    answerers: [{ id: 7, login: "owner" }],
  };

  it.each([
    ["review-prs", reviewPrsGraph, params],
    ["review-fix-prs", reviewFixPrsGraph, params],
    ["review-resolve-prs", reviewResolvePrsGraph, params],
    ["review-resolve-prs with checks and answerers", reviewResolvePrsGraph, paramsOf("acme/app", all)],
  ])("%s validates once its parameters are filled", (_name, graph, p) => {
    expect(githubAutomationParams.safeParse(p).success).toBe(true);
    const { graph: filled, missing } = renderParams(graph, p);
    expect(missing).toEqual([]);
    const installed = withAgentIds(filled, { [KEYS.reviewer]: AGENT, [KEYS.fixer]: AGENT });
    const errors = validateGraph(installed, lookup()).filter((i) => i.severity === "error");
    expect(errors).toEqual([]);
  });

  it("uses only the shared parameter names", () => {
    const names = new Set<string>();
    const walk = (v: unknown): void => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        if (typeof o.$param === "string") names.add(o.$param);
        else Object.values(o).forEach(walk);
      } else if (Array.isArray(v)) v.forEach(walk);
    };
    for (const g of [reviewPrsGraph, reviewFixPrsGraph, reviewResolvePrsGraph]) for (const n of g.nodes) walk(n.config);
    expect([...names].sort()).toEqual(Object.keys(githubAutomationParams.shape).sort());
  });

  it("wires Review and fix issues: autonomous review, every fixable finding, answers on the current head", () => {
    expect(reviewResolvePrs).toMatchObject({ key: "github/review-resolve-prs", version: 7, name: "Review and fix issues" });
    expect(reviewResolvePrs.agents).toEqual([KEYS.reviewer, KEYS.fixer]);
    const { graph } = renderParams(reviewResolvePrsGraph, paramsOf("acme/app", all));
    const node = (id: string) => graph.nodes.find((n) => n.id === id)!;
    const edge = (source: string, port: string | undefined) =>
      graph.edges.filter((e) => e.source === source && e.sourcePort === port).map((e) => e.target);

    expect(node("when").config).toMatchObject({
      repo: "acme/app",
      events: ["opened", "new_commit", "ready_for_review", "answered", "ci_failed", "base_sync", "ci_resumed"],
      answerers: [{ id: 7, login: "owner" }],
    });
    // An answer never starts a review: it goes straight to the fix of the answers.
    expect(node("is_answer").config).toEqual({ left: "{{trigger.event}}", op: "eq", right: "answered" });
    expect(edge("is_answer", "true")).toEqual(["fix_answers"]);
    expect(edge("is_answer", "false")).toEqual(["is_ci"]);
    // github-loop §4.1–4.3: a red CI goes to the CI fix, a base to sync to the sync, the rest to the review.
    expect(node("is_ci").config).toEqual({ left: "{{trigger.event}}", op: "eq", right: "ci_failed" });
    // It reads only which event started the run, and says so: CI may have failed on a run started otherwise.
    expect(node("is_ci").label).toBe("Started by a CI failure?");
    expect(edge("is_ci", "true")).toEqual(["fix_ci"]);
    expect(edge("is_ci", "false")).toEqual(["is_resumed"]);
    // A fix that waited for GitHub CI goes on once CI ran: the review's findings, no second review.
    expect(node("is_resumed").config).toEqual({ left: "{{trigger.event}}", op: "eq", right: "ci_resumed" });
    expect(edge("is_resumed", "true")).toEqual(["fix_resumed"]);
    expect(edge("is_resumed", "false")).toEqual(["is_base"]);
    expect(node("is_base").config).toEqual({ left: "{{trigger.event}}", op: "eq", right: "base_sync" });
    expect(edge("is_base", "true")).toEqual(["sync"]);
    expect(edge("is_base", "false")).toEqual(["review"]);
    expect(node("sync")).toMatchObject({
      type: "github.sync",
      config: { headSha: "{{trigger.headSha}}", baseSha: "{{trigger.baseSha}}", agentId: KEYS.fixer, landFixes: "own_prs", checks: ["pnpm test"], attempts: 4 },
    });

    expect(node("review").config).toMatchObject({ agentId: KEYS.reviewer, rubric: "autonomous", answerers: [{ id: 7, login: "owner" }] });
    expect(node("has_fixable").config).toEqual({ left: "{{nodes.review.output.fixable}}", op: "gt", right: "0" });
    expect(edge("review", "reviewed")).toEqual(["has_fixable"]);
    expect(edge("has_fixable", "true")).toEqual(["fix_all"]);
    // Questions are threads the review posts itself: no approval card in this graph.
    expect(graph.nodes.map((n) => n.type)).not.toContain("github.escalate");

    const fix = { agentId: KEYS.fixer, attempts: 4, retryModel: "claude-sonnet-5-5", landFixes: "own_prs", noChecks: "refuse", checks: ["pnpm test"] };
    expect(node("fix_ci").config).toMatchObject({ ...fix, findings: "ci", reviewId: "{{trigger.reviewId}}", headSha: "{{trigger.headSha}}" });
    expect(node("fix_all").config).toMatchObject({ ...fix, findings: "all", reviewId: "{{nodes.review.output.reviewId}}" });
    expect(node("fix_resumed").config).toMatchObject({ ...fix, findings: "all", reviewId: "{{trigger.reviewId}}", headSha: "{{trigger.headSha}}" });
    expect(node("fix_answers").config).toMatchObject({
      ...fix,
      findings: "answered",
      reviewId: "{{trigger.reviewId}}",
      headSha: "{{trigger.headSha}}",
      questionIds: "{{trigger.questionIds}}",
    });
  });

  it("leaves the small fix as it shipped, and lands only for Review and fix issues", () => {
    // Version 2 moved the runs to Wren and Bram (s5-roster), version 3 gives the review "Who may
    // answer" (#116), version 4 the trigger's label filter (#235); the small fix still never
    // lands (design §2.8).
    expect(reviewFixPrs.version).toBe(4);
    expect(reviewPrs.version).toBe(4);
    expect(paramsOf("acme/app", { ...all, fixMode: "small" }).landFixes).toBe("never");
    expect(paramsOf("acme/app", all).landFixes).toBe("own_prs");
    for (const g of [reviewPrsGraph, reviewFixPrsGraph])
      for (const n of g.nodes.filter((x) => x.type === "github.fix")) expect(n.config).not.toHaveProperty("landFixes");
  });

  it("an installed automation skips forks and keeps their cap with no edit (#116)", () => {
    // The graphs never name `forks` or `forkReviewsPerDay`: the trigger and the review step read
    // the schema defaults each time they are armed or run, as for a copy installed before.
    const tools = buildTools(() => null);
    const nodes = new Map(buildNodes(() => null, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
    for (const g of [reviewPrsGraph, reviewFixPrsGraph, reviewResolvePrsGraph]) {
      const { graph } = renderParams(g, paramsOf("acme/app", all));
      const when = graph.nodes.find((n) => n.type === "github.pull_request")!;
      expect(when.config).not.toHaveProperty("forks");
      expect(nodes.get("github.pull_request")!.config.parse(when.config)).toMatchObject({ forks: "skip" });
      const review = graph.nodes.find((n) => n.type === "github.review")!;
      expect(review.config).not.toHaveProperty("forkReviewsPerDay");
      const filled = { ...(review.config as object), prNumber: 1, headSha: "a".repeat(40), repo: "acme/app", agentId: AGENT };
      expect(nodes.get("github.review")!.config.parse(filled)).toMatchObject({ forkReviewsPerDay: 3 });
    }
  });

  it("hands each review step \"Who may answer\", so its prompt reads those people's comments too (#116)", () => {
    // A new version, so an installed automation shows the update; a copy that has not taken it
    // reviews with no list, as before. (Versions since moved on with the label filter, #235.)
    expect([reviewPrs.version, reviewFixPrs.version, reviewResolvePrs.version]).toEqual([4, 4, 7]);
    const tools = buildTools(() => null);
    const nodes = new Map(buildNodes(() => null, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
    for (const g of [reviewPrsGraph, reviewFixPrsGraph, reviewResolvePrsGraph]) {
      const { graph } = renderParams(g, paramsOf("acme/app", all));
      const review = graph.nodes.find((n) => n.type === "github.review")!;
      expect(review.config).toMatchObject({ answerers: [{ id: 7, login: "owner" }] });
      const filled = { ...(review.config as object), prNumber: 1, headSha: "a".repeat(40), repo: "acme/app", agentId: AGENT };
      expect(nodes.get("github.review")!.config.parse(filled)).toMatchObject({ answerers: [{ id: 7, login: "owner" }] });
      const { answerers: _gone, ...older } = filled as { answerers?: unknown };
      expect(nodes.get("github.review")!.config.parse(older)).toMatchObject({ answerers: [] });
    }
  });

  it("hands each trigger the repository's label filter; a copy without it fires on every PR (#235)", () => {
    // A new version, so an installed automation is rendered again from the new graph.
    expect([reviewPrs.version, reviewFixPrs.version, reviewResolvePrs.version]).toEqual([4, 4, 7]);
    const tools = buildTools(() => null);
    const nodes = new Map(buildNodes(() => null, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
    const trigger = nodes.get("github.pull_request")!;
    for (const g of [reviewPrsGraph, reviewFixPrsGraph, reviewResolvePrsGraph]) {
      expect(g.nodes.find((n) => n.id === "when")!.config).toMatchObject({ onlyLabel: { $param: "onlyLabel" } });
      const labelled = renderParams(g, paramsOf("acme/app", { ...all, onlyLabel: "auto-review" })).graph;
      const when = labelled.nodes.find((n) => n.type === "github.pull_request")!;
      expect(when.config).toMatchObject({ onlyLabel: "auto-review" });
      expect(trigger.config.parse(when.config)).toMatchObject({ onlyLabel: "auto-review" });
      const plain = renderParams(g, params).graph.nodes.find((n) => n.type === "github.pull_request")!;
      expect(trigger.config.parse(plain.config)).toMatchObject({ onlyLabel: "" });
      const { onlyLabel: _gone, ...older } = plain.config as { onlyLabel?: unknown };
      expect(trigger.config.parse(older)).toMatchObject({ onlyLabel: "" });
    }
  });

  it("a copy whose stored parameters predate onlyLabel, answerers, landFixes and checksMode renders with their defaults (#235)", () => {
    // The parameters a copy installed before any of the defaulted ones existed has stored.
    const { answerers: _a, landFixes: _l, checksMode: _c, onlyLabel: _o, ...older } = params;
    for (const entry of [reviewPrs, reviewFixPrs, reviewResolvePrs]) {
      // The slots alone cannot be filled from them: the defaults are needed.
      expect(renderParams(entry.graph, older).missing).toContain("onlyLabel");
      const { graph, missing } = renderParams(entry.graph, { ...entry.paramDefaults, ...older });
      expect(missing).toEqual([]);
      expect(graph.nodes.find((n) => n.id === "when")!.config).toMatchObject({ onlyLabel: "" });
      const installed = withAgentIds(graph, { [KEYS.reviewer]: AGENT, [KEYS.fixer]: AGENT });
      expect(validateGraph(installed, lookup()).filter((i) => i.severity === "error")).toEqual([]);
    }
    // The defaults are the parameters' own, and cover every parameter with one.
    expect(reviewResolvePrs.paramDefaults).toEqual({ answerers: [], landFixes: "never", checksMode: "ci", onlyLabel: "" });
    expect(githubAutomationParams.parse({ ...older, ...reviewResolvePrs.paramDefaults })).toEqual(githubAutomationParams.parse(older));
  });

  it("the editor's form for \"A pull request changes\" shows \"Only with label\" among the advanced fields (#235)", () => {
    const tools = buildTools(() => null);
    const trigger = buildNodes(() => null, new Map(tools.map((t) => [t.name, t]))).find((n) => n.type === "github.pull_request")!;
    const info = nodeTypeInfo({ pluginId: "github", value: trigger }, lookup());
    const field = (info.configSchema.properties as Record<string, Record<string, unknown>>).onlyLabel;
    expect(field).toMatchObject({
      type: "string",
      title: "Only with label",
      description: "Only pull requests that carry this label. Leave empty for every pull request.",
      advanced: true,
      maxLength: 50,
    });
    expect(info.configSchema.required ?? []).not.toContain("onlyLabel");
  });

  it("installs nothing on enable", () => {
    for (const a of bundle.automations ?? []) expect(a.installOnEnable).toBeFalsy();
  });

  it("runs the roster: Wren reviews, Bram fixes and syncs; the plugin ships no agent of its own", () => {
    expect(KEYS).toMatchObject({ reviewer: "core/wren", fixer: "core/bram" });
    expect(bundle.agents ?? []).toEqual([]);
    expect(reviewPrs.agents).toEqual(["core/wren", "core/bram"]);
    expect(reviewFixPrs.agents).toEqual(["core/wren", "core/bram"]);
    expect(reviewResolvePrs.agents).toEqual(["core/wren", "core/bram"]);
    const agentOf = (g: typeof reviewPrsGraph) =>
      Object.fromEntries(g.nodes.filter((n) => "agentId" in (n.config as object)).map((n) => [n.type, (n.config as { agentId: string }).agentId]));
    expect(agentOf(reviewPrsGraph)).toEqual({ "github.review": "core/wren", "github.fix": "core/bram" });
    expect(agentOf(reviewFixPrsGraph)).toEqual({ "github.review": "core/wren", "github.fix": "core/bram" });
    for (const n of reviewResolvePrsGraph.nodes) {
      const id = (n.config as { agentId?: string }).agentId;
      if (id) expect(id, n.id).toBe(n.type === "github.review" ? "core/wren" : "core/bram");
    }
  });
});
