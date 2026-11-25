// H-06: the API knows its first-party plugins in one place, `src/plugins/registry.ts`. Everything
// else reads plugins through the kernel (manifests, facts, registry), so a new plugin is one entry.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { harnessBinVar } from "../src/config.js";
import { firstPartyPlugins, harnessLoginRecipes, harnessRecipes, harnessesForProbe } from "../src/plugins/registry.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const REGISTRY = path.join("plugins", "registry.ts");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("plugin registry (H-06)", () => {
  it("only src/plugins/registry.ts imports a plugin package", () => {
    const offenders = sources(SRC)
      .filter((f) => path.relative(SRC, f) !== REGISTRY)
      .filter((f) => /from\s+["']@polvo\/plugin-[^"']+["']/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });

  it("no route names a first-party plugin id to branch on", () => {
    const offenders = sources(path.join(SRC, "routes"))
      .filter((f) => /===?\s*["'](slack|claude|cursor|codex|antigravity|research)["']/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });

  it("ships four harness plugins; Codex and Antigravity are off until switched on", () => {
    const harnesses = firstPartyPlugins().filter((p) => p.manifest.provides.includes("harness"));
    expect(harnesses.map((p) => p.manifest.id)).toEqual(["claude", "cursor", "codex", "antigravity"]);
    expect(harnesses.filter((p) => p.manifest.defaultEnabled).map((p) => p.manifest.id)).toEqual(["claude"]);
    // Approvals ask unless the owner says otherwise; Claude Code stays on its CLI transport.
    for (const id of ["claude", "codex", "antigravity"]) {
      const fields = harnesses.find((p) => p.manifest.id === id)!.manifest.settings?.fields ?? [];
      expect(fields.find((f) => f.key === "approvals")).toMatchObject({ kind: "select", default: "ask" });
    }
    const claude = harnesses[0]!.manifest.settings?.fields ?? [];
    expect(claude.find((f) => f.key === "transport")).toMatchObject({ kind: "select", default: "cli" });
  });

  it("every harness plugin has an install recipe; Claude Code owns its CLI, its ACP adapter and the adapter's CLI", () => {
    const recipes = harnessRecipes();
    expect(recipes.map((r) => [r.id, r.plugin ?? r.id])).toEqual([
      ["claude", "claude"],
      ["claude-acp", "claude"],
      ["claude-acp-cli", "claude"],
      ["cursor", "cursor"],
      ["codex", "codex"],
      ["antigravity", "antigravity"],
    ]);
    const plugins = new Set(firstPartyPlugins().map((p) => p.manifest.id));
    for (const r of recipes) expect(plugins.has(r.plugin ?? r.id)).toBe(true);
  });

  it("Claude Code's `cli` transport stays on the CLI it was verified on; `acp` gets its own (review H3)", () => {
    const [cli, , acpCli] = harnessRecipes();
    expect(cli).toMatchObject({ id: "claude", name: "Claude Code", version: "2.1.322", bin: "claude" });
    expect(acpCli).toMatchObject({ id: "claude-acp-cli", plugin: "claude", name: "Claude Code for ACP", version: "2.1.332", bin: "claude" });
    expect(acpCli!.versionMatches("2.1.332 (Claude Code)\n")).toBe(true);
    expect(acpCli!.versionMatches("2.1.322 (Claude Code)\n")).toBe(false);
    expect(harnessBinVar(acpCli!.id)).toBe("POLVO_CLAUDE_ACP_CLI_BIN");
  });

  it("sign-ins: Claude Code's token goes to its secret field; Codex and Antigravity keep a login file", () => {
    const logins = harnessLoginRecipes({ node: "/usr/bin/node" });
    expect(logins.map((l) => [l.recipe.id, l.recipe.kind ?? "token", l.slot])).toEqual([
      ["claude", "token", "token"],
      ["codex", "file", null],
      ["antigravity", "file", null],
    ]);
    // A sign-in runs the installed artifact of the recipe with its own id.
    const installable = new Set(harnessRecipes().map((r) => r.id));
    for (const l of logins) expect(installable.has(l.recipe.id)).toBe(true);
    // Codex types a code on OpenAI's page (nothing pasted back); Antigravity takes a pasted code.
    const [, codex, antigravity] = logins.map((l) => l.recipe);
    expect(codex).not.toHaveProperty("checkCode");
    expect(antigravity).toHaveProperty("checkCode");
  });

  it("the setup screen probes by recipe id, from the bins it is given", () => {
    const probes = harnessesForProbe({ bins: { claude: "/opt/x/claude" }, searchPath: null, devLogin: null, buildPath: [] });
    expect(probes.map((h) => h.id)).toEqual(["claude", "cursor"]);
  });
});
