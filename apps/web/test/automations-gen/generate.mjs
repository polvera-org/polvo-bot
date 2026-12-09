// The web mock's automation fixtures, made from the real packages: the editor catalog, the bundled
// automations and the validation goldens. Pure: the caller hands in the packages (catalog.mjs takes
// them from each package's dist/, test/automation-fixtures.test.ts from source) and gets the files'
// text back, formatted as the repository formats them. Nothing here writes a file.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/** The generated files, relative to the repository root. */
export const FIXTURE_FILES = {
  catalog: "apps/web/src/mock/fixtures/automations-catalog.ts",
  bundled: "apps/web/src/mock/fixtures/automations-bundled.ts",
  golden: "apps/web/test/automation-validation.golden.ts",
};

/**
 * The fixtures' data. `pkgs`: { kernel, automations, pagesTools (the pages package's tools module),
 * workStatus (the engine's work-status module), bundles, research, slack }; `root`: the repository.
 */
export function fixtureData(pkgs, root) {
  const { kernel, automations: autos, bundles, research, slack: slackPkg } = pkgs;
  const core = autos.createCoreNodes({ hub: {} });
  const pageTools = pkgs.pagesTools.pageTools({});
  // `work_status`, the read the Work loop and the Morning brief branch on: registered under `core`
  // by the API (`workStatusHost`). The stub reader is never called: nothing is executed here.
  const workStatus = pkgs.workStatus.workStatusKernelTool({
    readNote: () => {
      throw new Error("not called");
    },
  });

  // The Research plugin's own steps and tools (`buildContributions`, exactly what it registers per
  // space; the stub deps are never called: nothing is executed here).
  const contributions = research.buildContributions({
    config: research.parseConfig({}),
    clients: () => {
      throw new Error("not called");
    },
    store: {},
    now: () => new Date(0),
  });
  const researchTools = contributions.tools;
  const researchNodes = contributions.nodes.map((node) => ({ ...node, category: "tool" }));

  // Slack: the real `slack_post` tool and the two steps as the plugin registers them in `enable`.
  const slack = {
    id: "slack",
    name: "Slack",
    capabilities: { threads: true, edit: true, maxTextLen: 4000 },
  };
  const slackPost = slackPkg.createSlackPostTool({
    slackFor: () => {
      throw new Error("not called");
    },
    sentLog: slackPkg.createMemorySentLog(),
  });
  const slackTrigger = {
    ...kernel.channelMessageTrigger(slack, {
      type: "slack.message",
      label: "A Slack message",
      description:
        "Starts when you write to the bot in Slack: a direct message, a mention, or any message of yours in a channel it watches. A message that starts an automation does not also start a chat.",
    }),
    category: "trigger",
  };
  const slackSend = {
    ...kernel.nodeFromTool(slackPost, {
      type: "slack.send",
      label: "Send to Slack",
      description: "Posts a message in Slack, after you approve the exact text.",
    }),
    category: "message",
  };

  const reg = (pluginId, value) => ({ pluginId, value });
  const nodes = [
    ...core.map((n) => reg("core", n)),
    reg("slack", slackTrigger),
    reg("slack", slackSend),
    ...researchNodes.map((n) => reg("research", n)),
  ];
  const tools = [
    ...pageTools.map((t) => reg("core", t)),
    reg("core", workStatus),
    reg("slack", slackPost),
    ...researchTools.map((t) => reg("research", t)),
  ];
  const pluginNames = { core: "polvo", slack: "Slack", research: "Research" };
  const AGENTS = new Set(["agent_juno", "agent_scout"]);
  const lookup = {
    nodeType: (type) => nodes.find((n) => n.value.type === type),
    tool: (name) => tools.find((t) => t.value.name === name),
    pluginName: (id) => pluginNames[id],
    agentExists: (id) => AGENTS.has(id),
    workspaceExists: (id) => id === "ws_site",
  };

  const catalog = autos.editorCatalog(nodes, tools, lookup, { outputBytes: 65536, maxParallel: 4 });

  // ---------- validation goldens: graphs and what the real validator says ----------
  const cases = goldenCases();
  for (const b of bundles.catalog.bundle.automations ?? []) {
    const g = JSON.parse(JSON.stringify(b.graph));
    for (const node of g.nodes) if (node.config.agentId) node.config.agentId = "agent_juno";
    cases[`bundle_${b.key.replace("core/", "")}`] = g;
  }
  const golden = {
    env: { agents: [...AGENTS], workspaces: ["ws_site"] },
    cases: Object.fromEntries(
      Object.entries(cases).map(([k, g]) => [
        k,
        { graph: g, issues: autos.validateGraph(g, lookup) },
      ]),
    ),
  };

  // The bundled automations as the mock serves them, from the content files (listing words too).
  const dir = path.join(root, "packages/bundles/content/automations");
  const kinds = new Set(["core.schedule", "core.manual"]);
  const bundled = readdirSync(dir)
    .sort()
    .map((f) => {
      const b = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
      return {
        key: b.key,
        version: b.version,
        name: b.name,
        summary: b.summary,
        pitch: b.pitch,
        whenOn: b.whenOn,
        agents: b.agents,
        graph: {
          nodes: b.graph.nodes.map((n) => ({
            ...n,
            kind: kinds.has(n.type) ? "trigger" : "action",
          })),
          edges: b.graph.edges,
        },
      };
    });
  const bundledAgents = (bundles.catalog.bundle.agents ?? [])
    .filter((a) => ["core/lead", "core/quill"].includes(a.key))
    .map((a) => ({ key: a.key, name: a.name, summary: a.summary, avatarSeed: a.avatarSeed }));

  return { catalog, golden, bundled, bundledAgents };
}

/** The three files' text, before formatting: { [FIXTURE_FILES path]: text }. */
export function fixtureSources({ catalog, golden, bundled, bundledAgents }) {
  const json = (v) => JSON.stringify(v, null, 2);
  return {
    [FIXTURE_FILES.catalog]: `import type { EditorCatalog } from "@polvo/shared";

/**
 * The editor catalog, exactly as \`editorCatalog()\` of @polvo/automations answers it for a space
 * with the seven core step types, the page tools, the Slack plugin (a message trigger and "Send to
 * Slack") and the Research plugin (its seven stages as steps and tools). Generated from the real
 * packages, not written by hand; the mock filters it by the plugins switched on in the space.
 *
 * Generated by apps/web/test/automations-gen/catalog.mjs (its first lines say how);
 * test/automation-fixtures.test.ts fails when this file and the generator differ.
 */
export const fullEditorCatalog: EditorCatalog = ${json(catalog)};
`,
    [FIXTURE_FILES.bundled]: `import type { AutomationEdge, AutomationNode } from "@polvo/shared";

/**
 * The ready-made automations of @polvo/bundles (\`content/automations/*.json\`), as the plugin ships
 * them: agents written by key (\`core/quill\`), or \`main\` for the main agent. Generated from the
 * package by apps/web/test/automations-gen/catalog.mjs; the mock installs them the way \`install\`
 * does (switched off, with their source).
 */
export interface BundledEntry {
  key: string;
  version: number;
  name: string;
  summary: string;
  pitch: string;
  whenOn: string;
  agents: string[];
  graph: { nodes: AutomationNode[]; edges: AutomationEdge[] };
}

export const bundledAutomations: BundledEntry[] = ${json(bundled)};

/** The bundled agents those automations ask, as installing one adds them (\`bundleDeps\`). */
export const bundledAgents: { key: string; name: string; summary: string; avatarSeed: string }[] =
  ${json(bundledAgents)};
`,
    [FIXTURE_FILES.golden]: `import type { AutomationEdge, AutomationNode, GraphIssue } from "@polvo/shared";

/**
 * What the real \`validateGraph\` of @polvo/automations answers for these graphs (generated by
 * running it, not written by hand). The mock's validator must answer the same.
 */
interface GoldenNode {
  id: string;
  type: string;
  config: Record<string, unknown>;
  position: { x: number; y: number };
  label?: string;
  policy?: AutomationNode["policy"];
}
export const validationGolden: {
  env: { agents: string[]; workspaces: string[] };
  cases: Record<string, { graph: { nodes: GoldenNode[]; edges: AutomationEdge[] }; issues: GraphIssue[] }>;
} = ${json(golden)};
`,
  };
}

/** `sources` formatted with the repository's prettier settings, same keys. */
export async function formatFixtures(prettier, root, sources) {
  const out = {};
  for (const [rel, text] of Object.entries(sources)) {
    const filepath = path.join(root, rel);
    const options = (await prettier.resolveConfig(filepath)) ?? {};
    out[rel] = await prettier.format(text, { ...options, filepath });
  }
  return out;
}

/** The files' formatted text: { [FIXTURE_FILES path]: text }. */
export async function fixtureFiles(pkgs, prettier, root) {
  return formatFixtures(prettier, root, fixtureSources(fixtureData(pkgs, root)));
}

function goldenCases() {
  const n = (id, type, config = {}, extra = {}) => ({
    id,
    type,
    config,
    position: { x: 0, y: 0 },
    ...extra,
  });
  const e = (id, source, target, sourcePort) => ({
    id,
    source,
    target,
    ...(sourcePort ? { sourcePort } : {}),
  });
  return {
    sentence: {
      nodes: [
        n("when", "core.schedule", { at: "mon,tue,wed,thu,fri 08:00" }),
        n("ask", "core.prompt_agent", { agentId: "agent_scout", prompt: "Give me a digest." }),
      ],
      edges: [e("e1", "when", "ask")],
    },
    empty: { nodes: [], edges: [] },
    only_trigger: { nodes: [n("when", "core.manual")], edges: [] },
    no_trigger: {
      nodes: [n("ask", "core.prompt_agent", { agentId: "agent_scout", prompt: "x" })],
      edges: [],
    },
    missing_fields: {
      nodes: [
        n("when", "core.schedule", { at: "" }),
        n("ask", "core.prompt_agent", { agentId: "", prompt: "" }),
      ],
      edges: [e("e1", "when", "ask")],
    },
    bad_schedule: {
      nodes: [
        n("when", "core.schedule", { at: "every morning" }),
        n("say", "core.send_message", { text: "hi" }),
      ],
      edges: [e("e1", "when", "say")],
    },
    unknown_agent: {
      nodes: [
        n("when", "core.manual"),
        n("ask", "core.prompt_agent", { agentId: "agent_gone", prompt: "x" }),
      ],
      edges: [e("e1", "when", "ask")],
    },
    unreachable: {
      nodes: [
        n("when", "core.manual"),
        n("say", "core.send_message", { text: "a" }),
        n("lost", "core.send_message", { text: "b" }),
      ],
      edges: [e("e1", "when", "say")],
    },
    not_upstream: {
      nodes: [
        n("when", "core.manual"),
        n("a", "core.send_message", { text: "{{nodes.b.output.messageId}}" }),
        n("b", "core.send_message", { text: "b" }),
      ],
      edges: [e("e1", "when", "a"), e("e2", "when", "b")],
    },
    unknown_field: {
      nodes: [
        n("when", "core.manual"),
        n("ask", "core.prompt_agent", { agentId: "agent_scout", prompt: "Hi {{trigger.nothing}}" }),
        n("say", "core.send_message", { text: "{{nodes.ask.output.answer}}" }),
      ],
      edges: [e("e1", "when", "ask"), e("e2", "ask", "say")],
    },
    bad_template: {
      nodes: [
        n("when", "core.manual"),
        n("say", "core.send_message", { text: "{{ hello world }}" }),
      ],
      edges: [e("e1", "when", "say")],
    },
    branch: {
      nodes: [
        n("when", "core.manual"),
        n("ask", "core.prompt_agent", { agentId: "agent_scout", prompt: "Anything new?" }),
        n("check", "core.branch", { left: "{{nodes.ask.output.text}}", op: "contains" }),
        n("yes", "core.send_message", { text: "{{nodes.ask.output.text}}" }),
        n("no", "core.send_message", { text: "Nothing today." }),
      ],
      edges: [
        e("e1", "when", "ask"),
        e("e2", "ask", "check"),
        e("e3", "check", "yes", "true"),
        e("e4", "check", "no", "false"),
        e("e5", "check", "no", "maybe"),
      ],
    },
    cycle: {
      nodes: [
        n("when", "core.manual"),
        n("a", "core.send_message", { text: "a" }),
        n("b", "core.send_message", { text: "b" }),
      ],
      edges: [e("e1", "when", "a"), e("e2", "a", "b"), e("e3", "b", "a")],
    },
    two_triggers: {
      nodes: [
        n("when", "core.manual"),
        n("also", "core.schedule", { at: "daily 09:00" }),
        n("a", "core.send_message", { text: "a" }),
      ],
      edges: [e("e1", "when", "a"), e("e2", "also", "a")],
    },
    tool: {
      nodes: [
        n("when", "core.manual"),
        n("pub", "core.call_tool", { tool: "page_publish", input: {} }),
        n("bad", "core.call_tool", { tool: "nope_tool" }),
      ],
      edges: [e("e1", "when", "pub"), e("e2", "pub", "bad")],
    },
    approval: {
      nodes: [
        n("when", "core.manual"),
        n("ok", "core.wait_approval", { summary: "" }),
        n("say", "core.send_message", { text: "go" }),
      ],
      edges: [e("e1", "when", "ok"), e("e2", "ok", "say")],
    },
    bad_ids: {
      nodes: [
        n("When", "core.manual"),
        n("a", "core.send_message", { text: "a" }),
        n("a", "core.send_message", { text: "b" }),
      ],
      edges: [e("e1", "When", "a"), e("e2", "a", "ghost")],
    },
    plugin_off: {
      nodes: [n("when", "core.manual"), n("x", "github.open_issue", { title: "t" })],
      edges: [e("e1", "when", "x")],
    },
    extra_setting: {
      nodes: [
        n("when", "core.manual"),
        n("say", "core.send_message", { text: "hi", color: "red" }),
      ],
      edges: [e("e1", "when", "say")],
    },
    trigger_template: {
      nodes: [
        n("when", "core.schedule", { at: "{{now}}" }),
        n("say", "core.send_message", { text: "x" }),
      ],
      edges: [e("e1", "when", "say")],
    },
    research: {
      nodes: [
        n("when", "core.schedule", { at: "daily 07:00" }),
        n("collect", "research.collect", {}),
        n("score", "research.score", { researchRunId: "{{collect.output.researchRunId}}" }),
        n("ask", "core.prompt_agent", {
          agentId: "agent_scout",
          prompt: "Digest of {{score.output.counts.score}} stories",
        }),
        n("slack", "slack.send", { place: "#news", text: "{{ask.output.text}}" }),
      ],
      edges: [
        e("e1", "when", "collect"),
        e("e2", "collect", "score"),
        e("e3", "score", "ask"),
        e("e4", "ask", "slack"),
      ],
    },
  };
}
