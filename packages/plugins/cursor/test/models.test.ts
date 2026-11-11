// The model list: parsing `cursor-agent --list-models`, merging it with the curated metadata, the
// cache, the fallback when the CLI cannot list, and the key never leaving the sign-in loan.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { harnessModelSchema, type HarnessModel } from "@polvo/kernel";
import { createFakeSecrets, createTestHost, FAKE_CLI_PATH } from "@polvo/kernel/testing";

import { fixedAuth, type AuthLender } from "../src/auth.js";
import { createCursorHarness, listLiveModels } from "../src/harness.js";
import { createModelCache } from "../src/model-cache.js";
import {
  CURSOR_DEFAULT_MODEL,
  CURSOR_MODELS,
  guessTier,
  mergeModels,
  modelFamily,
  parseModelList,
} from "../src/models.js";
import { createCursorPlugin } from "../src/plugin.js";
import { fixture } from "./support.js";

const LIVE = readFileSync(fixture("list-models.txt"), "utf8");
const temps: string[] = [];
afterAll(() => temps.forEach((t) => rmSync(t, { recursive: true, force: true })));

/** A stand-in `cursor-agent` whose `--list-models` runs `body` (sh). */
function stubCli(body: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "polvo-cursor-models-test-"));
  temps.push(dir);
  const bin = join(dir, "cursor-agent");
  writeFileSync(
    bin,
    [
      "#!/bin/sh",
      'case "$1" in',
      "  --list-models) ;;",
      "  *) exit 2 ;;",
      "esac",
      ...body,
      "",
    ].join("\n"),
  );
  chmodSync(bin, 0o755);
  return bin;
}

describe("parseModelList", () => {
  it("reads the real 2026.11.10 output: header, blank lines and tip skipped", () => {
    const models = parseModelList(LIVE);
    expect(models).toHaveLength(276);
    expect(models[0]).toEqual({ id: "auto", name: "Auto" });
    expect(models.map((m) => m.id)).not.toContain("Available");
    expect(models.map((m) => m.id)).not.toContain("Tip:");
    expect(models.find((m) => m.id === "claude-opus-5-5-medium")?.name).toBe("Claude Opus 5.5 1M");
  });

  it("every curated id is in the live list", () => {
    const ids = new Set(parseModelList(LIVE).map((m) => m.id));
    for (const m of CURSOR_MODELS) expect(ids, m.id).toContain(m.id);
    expect(ids).toContain(CURSOR_DEFAULT_MODEL);
  });

  it("strips ANSI, zero-width characters and odd spacing", () => {
    const out = [
      "\u001b[1mAvailable models\u001b[0m",
      "",
      "\u001b[32mgrok-4.7-low-fast\u001b[0m - Grok 4.7  Low Fast\u200b\u200b",
      "   gpt-5.5-high   -   GPT-5.5 1M High  \r",
      "\ufeffkimi-k3-max - Kimi K3",
      "\t",
      "dup - first",
      "dup - second",
      "not a model line",
      "Tip: use --model <id> - to switch",
    ].join("\n");
    expect(parseModelList(out)).toEqual([
      { id: "grok-4.7-low-fast", name: "Grok 4.7 Low Fast" },
      { id: "gpt-5.5-high", name: "GPT-5.5 1M High" },
      { id: "kimi-k3-max", name: "Kimi K3" },
      { id: "dup", name: "first" },
    ]);
  });

  it("an empty or unrelated output gives nothing", () => {
    expect(parseModelList("")).toEqual([]);
    expect(parseModelList("Error: unknown option '--list-models'")).toEqual([]);
  });
});

describe("mergeModels", () => {
  const merged = mergeModels(parseModelList(LIVE));
  const byId = (id: string) => merged.find((m) => m.id === id);

  it("curated models first with their metadata, then the rest in the CLI's order", () => {
    expect(merged.slice(0, CURSOR_MODELS.length)).toEqual(CURSOR_MODELS);
    expect(merged).toHaveLength(276);
    expect(new Set(merged.map((m) => m.id)).size).toBe(merged.length);
    for (const m of merged) expect(harnessModelSchema.safeParse(m).success, m.id).toBe(true);
  });

  it("long-tail ids: CLI name, guessed tier, the family's price and context", () => {
    expect(byId("claude-opus-5-5-max")).toMatchObject({
      name: "Claude Opus 5.5 1M Max",
      tier: "deep",
      contextWindowTokens: 1_000_000,
      price: { inputMicrousdPerMTok: 4_000_000, outputMicrousdPerMTok: 20_000_000 },
    });
    expect(byId("claude-fable-5-2-high")?.price?.inputMicrousdPerMTok).toBe(8_000_000);
    expect(byId("claude-haiku-5-5-thinking-low")).toMatchObject({ tier: "fast" });
    expect(byId("claude-haiku-5-5-thinking-low")?.price?.outputMicrousdPerMTok).toBe(500_000);
  });

  it("`-fast` is billed at a premium: left unpriced; unverified providers stay unpriced", () => {
    expect(byId("claude-opus-5-5-high-fast")?.price).toBeUndefined();
    expect(byId("claude-opus-5-5-high-fast")?.contextWindowTokens).toBe(1_000_000);
    expect(byId("gpt-5.6-terra-high")?.price).toBeUndefined();
    expect(byId("gpt-5.6-terra-high")?.contextWindowTokens).toBe(1_000_000);
    expect(byId("grok-4.7-low")?.contextWindowTokens).toBeUndefined();
  });

  it("curated models the account lacks are left out; no live list gives the curated list", () => {
    expect(mergeModels([{ id: "auto", name: "Auto" }]).map((m) => m.id)).toEqual(["auto"]);
    expect(mergeModels([])).toEqual(CURSOR_MODELS);
  });

  it("families and tiers", () => {
    expect(modelFamily("claude-opus-5-5-xhigh-fast")).toBe("claude-opus-5-5");
    expect(modelFamily("claude-fable-5-thinking-high")).toBe("claude-fable-5");
    expect(modelFamily("claude-4.6-sonnet-medium-thinking")).toBe("claude-4.6-sonnet");
    expect(modelFamily("gpt-5.5-extra-high")).toBe("gpt-5.5");
    expect(guessTier("gpt-5.4-nano-high")).toBe("fast");
    expect(guessTier("gpt-5.6-sol-max")).toBe("deep");
    expect(guessTier("gpt-5.6-luna-low")).toBe("fast");
    expect(guessTier("glm-5.2-high")).toBe("balanced");
  });
});

describe("the cache", () => {
  const live: HarnessModel[] = [{ id: "x", name: "X", tier: "fast" }];

  it("lists once per TTL, shares a listing, and a failed listing falls back and retries sooner", async () => {
    let t = 0;
    let calls = 0;
    let answer: HarnessModel[] | null = null;
    const cache = createModelCache({
      load: () => {
        calls++;
        return Promise.resolve(answer);
      },
      ttlMs: 100,
      retryMs: 10,
      now: () => t,
    });
    expect(await cache.get()).toEqual(CURSOR_MODELS);
    expect(calls).toBe(1);
    answer = live;
    t = 5;
    expect(await cache.get()).toEqual(CURSOR_MODELS);
    expect(calls).toBe(1);
    t = 11;
    // Stale: answered at once, refreshed behind.
    expect(await cache.get()).toEqual(CURSOR_MODELS);
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get()).toEqual(live);
    expect(calls).toBe(2);
    t = 50;
    await Promise.all([cache.get(), cache.get()]);
    expect(calls).toBe(2);
  });

  it("a throwing loader gives the curated list", async () => {
    const cache = createModelCache({ load: () => Promise.reject(new Error("boom")) });
    expect(await cache.get()).toEqual(CURSOR_MODELS);
  });

  it("a slow first listing answers the curated list after the wait, and fills in later", async () => {
    let release!: (v: HarnessModel[]) => void;
    const cache = createModelCache({
      load: () => new Promise((r) => (release = r)),
      waitMs: 10,
    });
    expect(await cache.get()).toEqual(CURSOR_MODELS);
    release(live);
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get()).toEqual(live);
  });

  it("invalidate makes the next get list again", async () => {
    let calls = 0;
    const cache = createModelCache({
      load: () => {
        calls++;
        return Promise.resolve(live);
      },
    });
    await cache.get();
    cache.invalidate();
    await cache.get();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
  });

  it("callers get copies", async () => {
    const cache = createModelCache({ load: () => Promise.resolve(live) });
    (await cache.get())[0]!.name = "changed";
    expect((await cache.get())[0]!.name).toBe("X");
  });
});

describe("listing through the CLI", () => {
  it("reads the live list from `--list-models`", async () => {
    const bin = stubCli([`cat "${fixture("list-models.txt")}"`]);
    const models = await listLiveModels({ bin, lend: fixedAuth({ kind: "none" }) });
    expect(models).toHaveLength(276);
    expect(models!.slice(0, CURSOR_MODELS.length)).toEqual(CURSOR_MODELS);
  });

  it("falls back: missing binary, old CLI (unknown option), a failing CLI, a hang", async () => {
    const none = fixedAuth({ kind: "none" });
    expect(await listLiveModels({ bin: "/nonexistent/cursor-agent", lend: none })).toBeNull();
    const old = stubCli([`echo "error: unknown option '--list-models'" >&2`, "exit 1"]);
    expect(await listLiveModels({ bin: old, lend: none })).toBeNull();
    const empty = stubCli(["echo 'Available models'", "exit 0"]);
    expect(await listLiveModels({ bin: empty, lend: none })).toBeNull();
    const hang = stubCli(["sleep 5"]);
    expect(await listLiveModels({ bin: hang, lend: none, timeoutMs: 300 })).toBeNull();
    const broken: AuthLender = () => Promise.reject(new Error("store down"));
    expect(await listLiveModels({ bin: old, lend: broken })).toBeNull();
  });

  it("the harness answers the curated list when the CLI cannot list", async () => {
    // The fake CLI gets no fixture from the listing's env and exits non-zero.
    const h = createCursorHarness({ bin: FAKE_CLI_PATH, auth: fixedAuth({ kind: "none" }) });
    expect(await h.models()).toEqual(CURSOR_MODELS);
  });
});

describe("the key stays in the loan", () => {
  const KEY = "key_models_0123456789abcdef";

  it("the stored key reaches the CLI through secrets.use, and only models come back", async () => {
    const bin = stubCli([
      `[ "$CURSOR_API_KEY" = "${KEY}" ] || { echo "not signed in" >&2; exit 1; }`,
      `cat "${fixture("list-models.txt")}"`,
    ]);
    const secrets = createFakeSecrets({ apiKey: KEY });
    const lend: AuthLender = (fn) =>
      secrets.use("apiKey", (s) => fn({ kind: "apiKey", value: "value" in s ? s.value : "" }));
    const models = await listLiveModels({ bin, lend });
    expect(models).toHaveLength(276);
    expect(secrets.used).toEqual(["apiKey"]);
    expect(JSON.stringify(models)).not.toContain(KEY);
  });

  it("a CLI that echoes the key: those lines are dropped, the guard is never tripped", async () => {
    const bin = stubCli([
      'echo "auto - Auto"',
      'echo "leak-$CURSOR_API_KEY - $CURSOR_API_KEY"',
      'echo "x-1 - shows $CURSOR_API_KEY"',
    ]);
    const secrets = createFakeSecrets({ apiKey: KEY });
    const lend: AuthLender = (fn) =>
      secrets.use("apiKey", (s) => fn({ kind: "apiKey", value: "value" in s ? s.value : "" }));
    const models = await listLiveModels({ bin, lend });
    expect(models?.map((m) => m.id)).toEqual(["auto"]);
    expect(JSON.stringify(models)).not.toContain(KEY);
  });

  it("through the plugin: the space's key lists the account's models", async () => {
    const bin = stubCli([
      `[ "$CURSOR_API_KEY" = "${KEY}" ] || { echo "not signed in" >&2; exit 1; }`,
      `cat "${fixture("list-models.txt")}"`,
    ]);
    const host = await createTestHost({
      plugins: [createCursorPlugin()],
      env: {},
      secrets: { cursor: { apiKey: KEY } },
      config: { cursor: { binaryPath: bin } },
    });
    try {
      const models = await host.registry.harness("cursor")!.models();
      expect(models).toHaveLength(276);
      expect(models[0]!.id).toBe("auto");
      expect(JSON.stringify(models)).not.toContain(KEY);
    } finally {
      await host.dispose();
    }
  });
});
