// The runner's decision as a pure function: single cases, then random graphs driven to the end.
import type { AutomationGraph } from "@polvo/kernel";
import { describe, expect, it } from "vitest";

import { earnsCard, isGate, planStep, topoOrder, topology, type NodeSnapshot, type NodeStatus } from "../src/index.js";
import { edge, graph, node } from "./support/graphs.js";

const NOW = new Date("2026-11-09T12:00:00Z");
const n = (id: string) => node(id, "x");
const rowsOf = (states: Record<string, NodeStatus | [NodeStatus, string]>) =>
  new Map<string, NodeSnapshot>(
    Object.entries(states).map(([id, s]) => [
      id,
      Array.isArray(s)
        ? { status: s[0], port: s[1], nextAttemptAt: null }
        : { status: s, port: null, nextAttemptAt: null },
    ]),
  );
const opts = (over: Partial<Parameters<typeof planStep>[2]> = {}) => ({
  now: NOW,
  maxParallel: 4,
  onFailure: () => "stop" as const,
  triggerId: "t",
  ...over,
});

describe("planStep", () => {
  const diamond = graph(
    [n("t"), n("a"), n("b"), n("join")],
    [edge("t", "a"), edge("t", "b"), edge("a", "join"), edge("b", "join")],
  );

  it("starts parallel branches together and holds the join until both are decided", () => {
    expect(
      planStep(
        diamond,
        rowsOf({ t: "succeeded", a: "pending", b: "pending", join: "pending" }),
        opts(),
      ),
    ).toEqual({
      skip: [],
      start: ["a", "b"],
      close: null,
      nextWakeAt: null,
    });
    expect(
      planStep(
        diamond,
        rowsOf({ t: "succeeded", a: "succeeded", b: "running", join: "pending" }),
        opts(),
      ).start,
    ).toEqual([]);
    expect(
      planStep(
        diamond,
        rowsOf({ t: "succeeded", a: "succeeded", b: "waiting", join: "pending" }),
        opts(),
      ).start,
    ).toEqual([]);
  });

  it("a join runs when any branch arrived", () => {
    const plan = planStep(
      diamond,
      rowsOf({ t: "succeeded", a: "succeeded", b: "failed", join: "pending" }),
      opts({ onFailure: () => "continue" }),
    );
    expect(plan.start).toEqual(["join"]);
  });

  it("a branch not taken skips its whole subtree in one pass", () => {
    const g = graph(
      [n("t"), n("check"), n("yes"), n("yes2"), n("no")],
      [
        edge("t", "check"),
        edge("check:true", "yes"),
        edge("yes", "yes2"),
        edge("check:false", "no"),
      ],
    );
    const plan = planStep(
      g,
      rowsOf({
        t: "succeeded",
        check: ["succeeded", "false"],
        yes: "pending",
        yes2: "pending",
        no: "pending",
      }),
      opts(),
    );
    expect(plan).toMatchObject({ skip: ["yes", "yes2"], start: ["no"], close: null });
  });

  it("stop skips everything not started and lets running nodes finish", () => {
    const rows = rowsOf({ t: "succeeded", a: "failed", b: "running", join: "pending" });
    expect(planStep(diamond, rows, opts())).toMatchObject({
      skip: ["join"],
      start: [],
      close: null,
    });
    const done = rowsOf({ t: "succeeded", a: "failed", b: "succeeded", join: "skipped" });
    expect(planStep(diamond, done, opts()).close).toBe("failed");
  });

  it("closes succeeded, partial or failed", () => {
    const cont = opts({ onFailure: () => "continue" });
    expect(
      planStep(
        diamond,
        rowsOf({ t: "succeeded", a: "succeeded", b: "succeeded", join: "succeeded" }),
        cont,
      ).close,
    ).toBe("succeeded");
    expect(
      planStep(
        diamond,
        rowsOf({ t: "succeeded", a: "succeeded", b: "failed", join: "succeeded" }),
        cont,
      ).close,
    ).toBe("partial");
    expect(
      planStep(diamond, rowsOf({ t: "succeeded", a: "failed", b: "failed", join: "skipped" }), cont)
        .close,
    ).toBe("failed");
  });

  it("at most maxParallel run at once", () => {
    const wide = graph(
      [n("t"), ...["a", "b", "c", "d", "e", "f"].map(n)],
      ["a", "b", "c", "d", "e", "f"].map((id) => edge("t", id)),
    );
    const rows = rowsOf({
      t: "succeeded",
      a: "running",
      b: "running",
      c: "pending",
      d: "pending",
      e: "pending",
      f: "pending",
    });
    expect(planStep(wide, rows, opts()).start).toEqual(["c", "d"]);
    expect(planStep(wide, rows, opts({ maxParallel: 2 })).start).toEqual([]);
  });

  it("a retry waits for its time and asks for a wake-up", () => {
    const later = new Date(NOW.getTime() + 5000);
    const rows = new Map<string, NodeSnapshot>([
      ["t", { status: "succeeded", port: null, nextAttemptAt: null }],
      ["a", { status: "pending", port: null, nextAttemptAt: later }],
    ]);
    const g = graph([n("t"), n("a")], [edge("t", "a")]);
    expect(planStep(g, rows, opts())).toEqual({
      skip: [],
      start: [],
      close: null,
      nextWakeAt: later,
    });
    expect(planStep(g, rows, opts({ now: later })).start).toEqual(["a"]);
  });
});

// ---------- random graphs ----------

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A random DAG: node 0 is the trigger, every other node has at least one earlier parent. */
function randomDag(rand: () => number): AutomationGraph {
  const size = 2 + Math.floor(rand() * 10);
  const nodes = Array.from({ length: size }, (_, i) => n(i === 0 ? "t" : `n${i}`));
  const edges = [];
  for (let i = 1; i < size; i++) {
    const parents = new Set([Math.floor(rand() * i)]);
    while (rand() < 0.35) parents.add(Math.floor(rand() * i));
    for (const p of parents) {
      const port = rand() < 0.3 ? (rand() < 0.5 ? "true" : "false") : undefined;
      edges.push(edge(port ? `${nodes[p]!.id}:${port}` : nodes[p]!.id, nodes[i]!.id));
    }
  }
  return graph(nodes, edges);
}

describe("planStep on random graphs", () => {
  it("every node ends exactly once, never before its parents are decided, and the run closes", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rand = rng(seed);
      const g = randomDag(rand);
      const { parents } = topology(g);
      expect(topoOrder(g).cycle).toEqual([]);
      const policy = new Map(
        g.nodes.map((x) => [x.id, rand() < 0.5 ? ("stop" as const) : ("continue" as const)]),
      );
      const rows = new Map<string, NodeSnapshot>(
        g.nodes.map((x) => [
          x.id,
          { status: x.id === "t" ? "succeeded" : "pending", port: null, nextAttemptAt: null },
        ]),
      );
      const starts = new Map<string, number>();
      const final = (id: string) =>
        ["succeeded", "failed", "skipped"].includes(rows.get(id)!.status);
      let close: string | null = null;
      for (let step = 0; step < 500 && !close; step++) {
        const plan = planStep(g, rows, {
          now: NOW,
          maxParallel: 1 + Math.floor(rand() * 4),
          onFailure: (id) => policy.get(id)!,
          triggerId: "t",
        });
        for (const id of plan.skip) {
          expect(rows.get(id)!.status).toBe("pending");
          rows.set(id, { status: "skipped", port: null, nextAttemptAt: null });
        }
        for (const id of plan.start) {
          expect(rows.get(id)!.status).toBe("pending");
          for (const p of parents.get(id) ?? []) expect(final(p)).toBe(true);
          starts.set(id, (starts.get(id) ?? 0) + 1);
          rows.set(id, { status: "running", port: null, nextAttemptAt: null });
        }
        close = plan.close;
        if (close) break;
        // One running node finishes, in a random way.
        const running = [...rows].filter(
          ([, r]) => r.status === "running" || r.status === "waiting",
        );
        expect(running.length).toBeGreaterThan(0); // otherwise the run would hang
        const [id, row] = running[Math.floor(rand() * running.length)]!;
        const roll = rand();
        if (row.status === "running" && roll < 0.15) rows.set(id, { ...row, status: "waiting" });
        else if (roll < 0.35) rows.set(id, { status: "failed", port: null, nextAttemptAt: null });
        else
          rows.set(id, {
            status: "succeeded",
            port: rand() < 0.4 ? (rand() < 0.5 ? "true" : "false") : null,
            nextAttemptAt: null,
          });
      }
      expect(close, `seed ${seed} never closed`).not.toBeNull();
      for (const x of g.nodes) {
        expect(final(x.id), `seed ${seed}: ${x.id} is ${rows.get(x.id)!.status}`).toBe(true);
        expect(starts.get(x.id) ?? 0).toBeLessThanOrEqual(1);
        // A node that ran had a parent that succeeded through the connecting port.
        if (x.id !== "t" && rows.get(x.id)!.status !== "skipped") expect(starts.get(x.id)).toBe(1);
      }
      const failed = [...rows.values()].some((r) => r.status === "failed");
      if (!failed) expect(close).toBe("succeeded");
      else expect(["failed", "partial"]).toContain(close);
      // Planning a closed run again changes nothing.
      expect(
        planStep(g, rows, {
          now: NOW,
          maxParallel: 4,
          onFailure: (id) => policy.get(id)!,
          triggerId: "t",
        }),
      ).toMatchObject({ skip: [], start: [] });
    }
  });
});

describe("earnsCard: when a run's card goes into the routine's thread", () => {
  /** The space's tools: `sample_lookup` reads, `page_deploy` writes; anything else is unknown. */
  const EFFECTS: Record<string, "read" | "write"> = { sample_lookup: "read", page_deploy: "write" };
  const gate = (n: Parameters<typeof isGate>[0]) => isGate(n, (name) => EFFECTS[name] === "read");
  const withTool = (tool: string) =>
    graph(
      [
        node("t", "core.schedule"),
        node("status", "core.call_tool", { tool }),
        node("go", "core.branch"),
        node("ask", "core.prompt_agent"),
      ],
      [edge("t", "status"), edge("status", "go"), edge("go:true", "ask")],
    );
  const loop = withTool("sample_lookup");
  const at = (states: Record<string, NodeStatus>) => rowsOf(states);
  const NOT_NOW = { t: "succeeded", status: "succeeded", go: "succeeded", ask: "skipped" } as const;

  it.each<[string, Record<string, NodeStatus>, "succeeded" | "partial" | "failed" | null, boolean]>([
    ["only the read tool has started: wait", { t: "succeeded", status: "running", go: "pending", ask: "pending" }, null, false],
    ["it only read tools and branched to nothing: never", { t: "succeeded", status: "succeeded", go: "succeeded", ask: "skipped" }, "succeeded", false],
    ["a step past the gate started", { t: "succeeded", status: "succeeded", go: "succeeded", ask: "running" }, null, true],
    ["a gate step waits (an approval)", { t: "succeeded", status: "waiting", go: "pending", ask: "pending" }, null, true],
    ["the gate failed", { t: "succeeded", status: "failed", go: "skipped", ask: "skipped" }, "failed", true],
    ["the run ran to its last step", { t: "succeeded", status: "succeeded", go: "succeeded", ask: "succeeded" }, "succeeded", true],
  ])("%s", (_name, states, close, want) => {
    expect(earnsCard(loop, at(states), close, "t", gate)).toBe(want);
  });

  it("a tool that writes is not a gate: written, then a branch to nothing, it earns its card", () => {
    expect(earnsCard(withTool("page_deploy"), at(NOT_NOW), "succeeded", "t", gate)).toBe(true);
    expect(earnsCard(withTool("page_deploy"), at({ t: "succeeded", status: "running", go: "pending", ask: "pending" }), null, "t", gate)).toBe(true);
  });

  it("a tool the space does not know is not a gate: it earns its card", () => {
    expect(earnsCard(withTool("gone_tool"), at(NOT_NOW), "succeeded", "t", gate)).toBe(true);
    expect(earnsCard(graph([node("t", "core.manual"), node("x", "core.call_tool", {})], [edge("t", "x")]), rowsOf({ t: "succeeded", x: "running" }), null, "t", gate)).toBe(true);
  });

  it("the core read steps are gates: a Work loop that read and branched to nothing stays quiet (#643)", () => {
    for (const type of ["core.read_agent_runs", "core.read_agents_working", "core.read_waiting_on_owner"])
      expect(gate(node("r", type))).toBe(true);
    const g = graph(
      [
        node("t", "core.schedule"),
        node("working", "core.read_agents_working"),
        node("waiting", "core.read_waiting_on_owner"),
        node("go", "core.branch"),
        node("ask", "core.prompt_agent"),
      ],
      [edge("t", "working"), edge("working", "waiting"), edge("waiting", "go"), edge("go:true", "ask")],
    );
    const quiet = { t: "succeeded", working: "succeeded", waiting: "succeeded", go: "succeeded", ask: "skipped" } as const;
    expect(earnsCard(g, rowsOf(quiet), "succeeded", "t", gate)).toBe(false);
    expect(earnsCard(g, rowsOf({ ...quiet, ask: "running" }), null, "t", gate)).toBe(true);
  });

  it("isGate: a branch, a read step, or a call of a read tool; nothing else", () => {
    expect(gate(node("b", "core.branch"))).toBe(true);
    expect(gate(node("r", "core.call_tool", { tool: "sample_lookup" }))).toBe(true);
    expect(gate(node("w", "core.call_tool", { tool: "page_deploy" }))).toBe(false);
    expect(gate(node("u", "core.call_tool", { tool: "gone_tool" }))).toBe(false);
    expect(gate(node("s", "core.send_message"))).toBe(false);
  });

  it("a graph with no gate earns it as soon as its first step starts", () => {
    const g = graph([node("t", "core.manual"), node("say", "core.send_message")], [edge("t", "say")]);
    expect(earnsCard(g, rowsOf({ t: "succeeded", say: "running" }), null, "t", gate)).toBe(true);
  });
});
