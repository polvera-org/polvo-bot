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
    const offenders = sources(path.join(SRC, "modules"))
      .filter((f) => /===?\s*["'](slack|claude|cursor|codex|antigravity|crabagent|pi|research)["']/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });

  it("ships six harness plugins; Codex, Antigravity, crabagent and pi are off until switched on", () => {
    const harnesses = firstPartyPlugins().filter((p) => p.manifest.provides.includes("harness"));
    expect(harnesses.map((p) => p.manifest.id)).toEqual(["claude", "cursor", "codex", "antigravity", "crabagent", "pi"]);
    expect(harnesses.filter((p) => p.manifest.defaultEnabled).map((p) => p.manifest.id)).toEqual(["claude"]);
    // Approvals ask unless the owner says otherwise; Claude Code stays on its CLI transport.
    for (const id of ["claude", "codex", "antigravity", "crabagent", "pi"]) {
      const fields = harnesses.find((p) => p.manifest.id === id)!.manifest.settings?.fields ?? [];
      expect(fields.find((f) => f.key === "approvals")).toMatchObject({ kind: "select", default: "ask" });
    }
    const claude = harnesses[0]!.manifest.settings?.fields ?? [];
    expect(claude.find((f) => f.key === "transport")).toMatchObject({ kind: "select", default: "cli" });
  });

  it("every harness plugin has an install recipe; Claude Code owns its CLI and its ACP adapter", () => {
    const recipes = harnessRecipes();
    expect(recipes.map((r) => [r.id, r.plugin ?? r.id])).toEqual([
      ["claude", "claude"],
      ["claude-acp", "claude"],
      ["cursor", "cursor"],
      ["codex", "codex"],
      ["antigravity", "antigravity"],
      ["crabagent", "crabagent"],
      ["pi", "pi"],
    ]);
    const plugins = new Set(firstPartyPlugins().map((p) => p.manifest.id));
    for (const r of recipes) expect(plugins.has(r.plugin ?? r.id)).toBe(true);
  });

  it("Claude Code: one CLI for both transports, its id's bin variable the only one (O-1)", () => {
    const recipes = harnessRecipes();
    const cli = recipes[0]!;
    expect(cli).toMatchObject({ id: "claude", name: "Claude Code", version: "2.1.332", bin: "claude" });
    expect(cli.versionMatches("2.1.332 (Claude Code)\n")).toBe(true);
    expect(cli.versionMatches("2.1.322 (Claude Code)\n")).toBe(false);
    expect(recipes.filter((r) => r.bin === "claude").map((r) => r.id)).toEqual(["claude"]);
    expect(harnessBinVar(cli.id)).toBe("POLVO_CLAUDE_BIN");
  });

  it("crabagent: Sandcrab's pinned static build, its binary named by POLVO_CRABAGENT_BIN; no sign-in", () => {
    const crab = harnessRecipes().find((r) => r.id === "crabagent")!;
    expect(crab).toMatchObject({ plugin: "crabagent", name: "crabagent", version: "0.3.0", bin: "crabagent" });
    expect(crab.versionMatches("crabagent 0.3.0\n")).toBe(true);
    expect(harnessBinVar(crab.id)).toBe("POLVO_CRABAGENT_BIN");
    expect(harnessLoginRecipes({ node: "/usr/bin/node" }).map((l) => l.recipe.id)).not.toContain("crabagent");
  });

  it("pi: the pinned npm package, its entry named by POLVO_PI_BIN; no sign-in (API keys only)", () => {
    const pi = harnessRecipes().find((r) => r.id === "pi")!;
    expect(pi).toMatchObject({ name: "pi coding agent", version: "1.8.0" });
    expect(harnessBinVar(pi.id)).toBe("POLVO_PI_BIN");
    expect(harnessLoginRecipes({ node: "/usr/bin/node" }).map((l) => l.recipe.id)).not.toContain("pi");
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
