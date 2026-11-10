// The mock answers the frozen automations contract: the same client functions the live contract
// test drives against the real server (`apps/api/test/contract/automations.test.ts`), every answer
// parsed with the shared schemas.
import {
  automationRunSchema,
  automationSchema,
  automationUpdatePreviewSchema,
  bundledAutomationSchema,
  editorCatalogSchema,
  graphIssueSchema,
} from "@polvo/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  applyAutomationUpdate,
  cancelAutomationRun,
  createAutomation,
  decideAutomationStep,
  duplicateAutomation,
  getAutomation,
  getAutomationRun,
  getAutomationUpdatePreview,
  getEditorCatalog,
  installBundledAutomation,
  listAutomations,
  listBundledAutomations,
  refusedIssues,
  retryAutomationRun,
  runAutomation,
  updateAutomation,
  validateAutomationGraph,
} from "../src/api";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

const auto = (v: unknown) => automationSchema.parse(v);
const run = (v: unknown) => automationRunSchema.parse(v);

const waitGraph = {
  nodes: [
    {
      id: "when",
      type: "core.manual",
      kind: "trigger" as const,
      label: "",
      config: {},
      position: { x: 0, y: 0 },
    },
    {
      id: "ok",
      type: "core.wait_approval",
      kind: "action" as const,
      label: "Wait for my OK",
      config: { summary: "Go on?" },
      position: { x: 0, y: 0 },
    },
    {
      id: "tell",
      type: "core.send_message",
      kind: "action" as const,
      label: "Tell me",
      config: { text: "Done." },
      position: { x: 0, y: 0 },
    },
  ],
  edges: [
    { id: "e1", source: "when", target: "ok" },
    { id: "e2", source: "ok", target: "tell" },
  ],
};

function start() {
  startMockServer();
  setActiveSpaceId(SPACE.polvera);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the mock speaks the automations contract", () => {
  it("lists, catalogs and validates in the shared shapes", async () => {
    start();
    const list = automationSchema.array().parse(await listAutomations());
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((a) => typeof a.timeZone === "string")).toBe(true);
    const cat = editorCatalogSchema.parse(await getEditorCatalog());
    expect(cat.nodeTypes.map((t) => t.type)).toEqual(
      expect.arrayContaining(["core.prompt_agent", "core.send_message"]),
    );
    expect(cat.timeZone).toBeTruthy();
    const issues = graphIssueSchema.array().parse(
      await validateAutomationGraph({
        nodes: [waitGraph.nodes[0]!, { ...waitGraph.nodes[1]!, config: { summary: "" } }],
        edges: [waitGraph.edges[0]!],
      }),
    );
    expect(issues.some((i) => i.nodeId === "ok" && i.field === "summary")).toBe(true);
  });

  it("a waiting step has its own state; yes, no, stop and retry", async () => {
    start();
    const a = auto(await createAutomation({ name: "Ask first", enabled: true, ...waitGraph }));
    const first = run(await runAutomation(a.id));
    const waiting = await vi.waitFor(async () => {
      const r = run(await getAutomationRun(first.id));
      const step = r.nodes.find((n) => n.nodeId === "ok");
      if (step?.status !== "waiting") throw new Error("not yet");
      return step;
    });
    expect(waiting.waitingFor).toBe("approval");
    expect(auto(await getAutomation(a.id)).waitingRunId).toBe(first.id);
    run(await decideAutomationStep(first.id, "ok", "approve"));
    await vi.waitFor(async () => {
      expect(run(await getAutomationRun(first.id)).status).toBe("succeeded");
    });

    const second = run(await runAutomation(a.id));
    await vi.waitFor(async () => {
      const r = run(await getAutomationRun(second.id));
      expect(r.nodes.find((n) => n.nodeId === "ok")?.status).toBe("waiting");
    });
    const stopped = run(await cancelAutomationRun(second.id));
    expect(stopped.status).toBe("canceled");
    expect(stopped.nodes.find((n) => n.nodeId === "ok")?.reason).toBe("stopped");
    const again = run(await retryAutomationRun(second.id));
    expect(again.retryOf).toBe(second.id);
  });

  it("refuses to switch on a graph with errors, with details.reason invalid_graph", async () => {
    start();
    const a = auto(
      await createAutomation({
        name: "Half done",
        enabled: false,
        nodes: [waitGraph.nodes[0]!, { ...waitGraph.nodes[1]!, config: { summary: "" } }],
        edges: [waitGraph.edges[0]!],
      }),
    );
    expect(a.disabledReason?.kind).toBe("needs_fix");
    const err = await updateAutomation(a.id, { enabled: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(refusedIssues(err)?.[0]?.nodeId).toBe("ok");
  });

  it("ready-made: install switched off, preview, take the plugin's version, duplicate", async () => {
    start();
    const bundled = bundledAutomationSchema.array().parse(await listBundledAutomations());
    const plan = bundled.find((b) => b.key === "core/plan-my-day")!;
    const a = auto(await installBundledAutomation(plan.key, plan.pluginId));
    expect(a.enabled).toBe(false);
    const preview = automationUpdatePreviewSchema.parse(await getAutomationUpdatePreview(a.id));
    expect(preview.source.key).toBe(plan.key);
    const renamed = a.nodes.map((n) => (n.kind === "action" ? { ...n, label: "Mine now" } : n));
    expect(auto(await updateAutomation(a.id, { nodes: renamed })).source?.edited).toBe(true);
    const refused = await applyAutomationUpdate(a.id).catch((e: unknown) => e);
    expect(refused instanceof ApiError && refused.status).toBe(409);
    expect(auto(await applyAutomationUpdate(a.id, true)).source?.edited).toBe(false);
    const copy = auto(await duplicateAutomation(a.id));
    expect(copy.name).toBe(`${a.name} (copy)`);
    expect(copy.enabled).toBe(false);
  });
});
