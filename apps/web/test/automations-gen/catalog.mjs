// Generates the editor catalog the web mock serves, from the real packages, and validation goldens.
// Usage (from the repo root, after `pnpm build`):
//   mkdir -p /tmp/gen && node apps/web/test/automations-gen/catalog.mjs "$PWD" /tmp/gen/catalog.json /tmp/gen/golden.json
//   node apps/web/test/automations-gen/emit.mjs /tmp/gen "$PWD" && npx prettier --write apps/web/src/mock/fixtures/automations-*.ts apps/web/test/automation-validation.golden.ts
import { writeFileSync } from "node:fs";

const [root, outCatalog, outGolden] = process.argv.slice(2);
const kernel = await import(`${root}/packages/kernel/dist/index.js`);
const autos = await import(`${root}/packages/automations/dist/index.js`);
const pagesTools = await import(`${root}/packages/pages/dist/tools.js`);
const { catalog: bundles } = await import(`${root}/packages/bundles/dist/index.js`);
const { z } = await import(`${root}/packages/kernel/node_modules/zod/index.js`);

const core = autos.createCoreNodes({ hub: {} });
const pageTools = pagesTools.pageTools({});

// Research stages (the pipeline's shape, architecture 9.7), as the Research plugin registers them.
const STAGES = [
  ["collect", "Collect stories", "Gathers new stories from your research feeds."],
  ["enrich", "Read the stories", "Reads each story in full and notes who, what and when."],
  ["cluster", "Group the stories", "Puts stories about the same thing together."],
  ["corroborate", "Check the sources", "Looks for a second source for each group."],
  ["score", "Rank what matters", "Scores each group by how much it matters to your topics."],
  ["dossier", "Write the dossier", "Writes one page per top story, with sources."],
  ["markets", "Check the markets", "Notes market moves on the companies you follow."],
];
const stageOutput = z.strictObject({
  researchRunId: z.string().meta({ description: "The research run, to hand to the next stage." }),
  counts: z.record(z.string(), z.number()).meta({ description: "How many items this stage kept." }),
});
const researchTools = STAGES.map(([name, title, description]) =>
  kernel.defineTool({
    name: `research_${name}`,
    title,
    description,
    input: z.strictObject({
      researchRunId: z.string().optional().meta({
        title: "Research run",
        description: "Leave empty to start a new run; later stages take the one from Collect.",
      }),
    }),
    output: stageOutput,
    effect: "write",
    estimateCost: () => 1000,
    execute: () => Promise.resolve({ output: { researchRunId: "", counts: {} } }),
  }),
);
const researchNodes = researchTools.map((tool, i) => ({
  ...kernel.nodeFromTool(tool, {
    type: `research.${STAGES[i][0]}`,
    label: STAGES[i][1],
    description: STAGES[i][2],
  }),
  category: "tool",
}));

const slack = {
  id: "slack",
  name: "Slack",
  capabilities: { threads: true, edit: true, maxTextLen: 4000 },
};
const slackTrigger = {
  ...kernel.channelMessageTrigger(slack, {
    type: "slack.message",
    label: "A Slack message",
    description: "Starts when someone writes to polvo on Slack, or in a channel you pick.",
  }),
  category: "trigger",
};
const slackSend = {
  ...kernel.channelSendNode(slack, {
    type: "slack.send",
    label: "Send to Slack",
    description: "Posts a message in a Slack channel, after you approve the exact text.",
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
writeFileSync(outCatalog, JSON.stringify(catalog, null, 2) + "\n");

// ---------- validation goldens: graphs and what the real validator says ----------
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
const cases = {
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
    nodes: [n("when", "core.manual"), n("say", "core.send_message", { text: "{{ hello world }}" })],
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
    nodes: [n("when", "core.manual"), n("say", "core.send_message", { text: "hi", color: "red" })],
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
for (const b of bundles.bundle.automations ?? []) {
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
writeFileSync(outGolden, JSON.stringify(golden, null, 2) + "\n");

// The bundled automations as the mock serves them, from the content files (listing words too).
const { readdirSync, readFileSync } = await import("node:fs");
const dir = `${root}/packages/bundles/content/automations/`;
writeFileSync(
  outGolden.replace(/[^/]+$/, "bundled.json"),
  JSON.stringify(
    readdirSync(dir)
      .sort()
      .map((f) => {
        const b = JSON.parse(readFileSync(dir + f, "utf8"));
        return {
          key: b.key,
          version: b.version,
          name: b.name,
          summary: b.summary,
          pitch: b.pitch,
          whenOn: b.whenOn,
          agents: b.agents,
          graph: b.graph,
        };
      }),
    null,
    2,
  ) + "\n",
);
const ag = (bundles.bundle.agents ?? []).filter((a) => ["core/juno", "core/quill"].includes(a.key));
writeFileSync(
  outGolden.replace(/[^/]+$/, "bundled-agents.json"),
  JSON.stringify(
    ag.map((a) => ({ key: a.key, name: a.name, summary: a.summary, avatarSeed: a.avatarSeed })),
    null,
    2,
  ) + "\n",
);
console.log(
  "nodeTypes",
  catalog.nodeTypes.length,
  "tools",
  catalog.tools.length,
  "presets",
  catalog.presets.length,
  "cases",
  Object.keys(cases).length,
);
