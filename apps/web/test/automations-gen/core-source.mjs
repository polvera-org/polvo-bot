// Run from the repo root after `pnpm --filter "@polvo/bundles..." build`: node apps/web/test/automations-gen/core-source.mjs "$PWD" && npx prettier --write apps/web/src/mock/fixtures/market.ts
//
// Regenerates the agents and skills of CORE_SOURCE in apps/web/src/mock/fixtures/market.ts from
// the built @polvo/bundles catalog. The automations after them in the array, and everything else
// in the file, are left as they are.
import { readFileSync, writeFileSync } from "node:fs";

const [root] = process.argv.slice(2);
if (!root) throw new Error("usage: node core-source.mjs <repo-root>");
const { catalog } = await import(`${root}/packages/bundles/dist/index.js`);
const file = `${root}/apps/web/src/mock/fixtures/market.ts`;
const src = readFileSync(file, "utf8");

const listing = (key) => catalog.listings.find((l) => l.key === key);
const agents = catalog.bundle.agents.map((a) => {
  const l = listing(a.key);
  return {
    key: a.key,
    kind: "agent",
    version: String(a.version),
    name: a.name,
    summary: a.summary,
    pitch: l.pitch,
    tags: a.tags,
    needsPlugins: l.needsPlugins,
    description: a.description,
    avatarSeed: a.avatarSeed,
    tools: a.tools,
    skills: a.skills,
    directChat: a.directChat,
    traits: l.traits,
    suggested: l.suggested,
    ...(l.canLead ? { canLead: true } : {}),
    instructions: a.instructions,
  };
});
// The main agent first, then the rest in file order (the sort is stable).
agents.sort((x, y) => (x.key === "core/lead" ? -1 : y.key === "core/lead" ? 1 : 0));
const skills = catalog.bundle.skills.map((s) => {
  const l = listing(s.key);
  return {
    key: s.key,
    kind: "skill",
    version: String(s.version),
    name: s.name,
    summary: s.summary,
    pitch: l.pitch,
    tags: s.tags,
    needsPlugins: l.needsPlugins,
    description: s.description,
    body: s.body,
  };
});

const open = "export const CORE_SOURCE: CoreSource[] = [\n";
const start = src.indexOf(open);
const firstAutomation = src.indexOf('  {\n    key: "core/friday-changelog",');
if (start < 0 || firstAutomation < start)
  throw new Error("market.ts layout changed: CORE_SOURCE or its first automation not found");

// An object literal, two-space indented, with bare keys. `suggested` stays on one line, as
// prettier keeps an object on the line its brace opens on.
const literal = (o) =>
  JSON.stringify(o, null, 2)
    .replace(
      /"suggested": \{\s*"runCapMicrousd": (\d+),\s*"weeklyCapMicrousd": (\d+)\s*\}/,
      "suggested: { runCapMicrousd: $1, weeklyCapMicrousd: $2 }",
    )
    .replace(/^/gm, "  ")
    // Only a key starts a line: text inside a string value is never touched.
    .replace(/^(\s*)"([A-Za-z]+)":/gm, "$1$2:");
const entries = [...agents, ...skills].map((o) => `${literal(o)},\n`).join("");
writeFileSync(file, src.slice(0, start) + open + entries + src.slice(firstAutomation));
console.log(`CORE_SOURCE: ${agents.length} agents, ${skills.length} skills`);
