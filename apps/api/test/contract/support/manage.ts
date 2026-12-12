// The composed server for the manage contract tests (agents, skills, team, plugins, market,
// settings), driven through the web app's own client modules. Two shapes:
//
// - `fake`: the kernel's fake harness registered as `claude` (as `../../e2e/support/stack.ts`), so
//   a test reads exactly what the engine asked a run for (`fake.runs`).
// - `real`: the real Claude and Cursor plugins on stand-in binaries (`recording-claude.mjs`,
//   `fake-cursor-agent.mjs`), with a PATH that cannot reach a real `claude` or `cursor-agent`, so a
//   test reads what the Claude plugin really wrote for the CLI (instructions file, skills plugin).
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Plugin } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import { vi } from "vitest";

import { compose } from "../../../src/compose.js";
import type { ComposeOptions } from "../../../src/compose.js";
import type { PushSender } from "../../../src/push/index.js";
import { loadConfig } from "../../../src/config.js";
import { Client, FAST_ENGINE, ORIGIN, fakeHarnessPlugin, freePort, removeDir, retryOnPortClash, setupOwner, stackEnv, tempDir, throwawayDb } from "../../e2e/support/stack.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const WEB = path.resolve(here, "../../../../web/src");
const RECORDING_CLAUDE = path.join(here, "recording-claude.mjs");
const FAKE_CURSOR = path.join(here, "fake-cursor-agent.mjs");

/** What the recording stand-in saw for one run: the instructions file and the skills plugin. */
export interface ClaudeRecord {
  argv: string[];
  instructions: string | null;
  pluginManifest: { name: string } | null;
  skills: Record<string, string>;
}

export interface Manage {
  c: Client;
  spaceId: string;
  api: string;
  /** The voice listener (ElevenLabs' side), or null without POLVO_VOICE_URL. */
  voice: string | null;
  fake: FakeHarness | null;
  composed: Awaited<ReturnType<typeof compose>>;
  /** Records of the real Claude plugin's runs, oldest first (`real` only). */
  claudeRecords(): ClaudeRecord[];
  /** A web client module, `apps/web/src/<rel>`, with `fetch` pointed at this server. */
  web<T>(rel: string): Promise<T>;
  stop(): Promise<void>;
}

/** Only the directories of node and git: no real `claude` or `cursor-agent` can be found. */
function cleanPath(): string {
  const dirs = new Set<string>([path.dirname(process.execPath), "/usr/bin", "/bin"]);
  return [...dirs].join(path.delimiter);
}

export async function startManage(o: {
  mode: "fake" | "real";
  extraPlugins?: Plugin[];
  /** Extra host env, e.g. `POLVO_GITHUB_API_BASE` pointed at the fake GitHub. */
  env?: Record<string, string>;
  /** Replaces the Web Push sender (a fake that records; never a real push service). */
  pushSender?: PushSender;
  /** Where log lines go (default stdout); the level is `POLVO_LOG_LEVEL` in `env`. */
  logDestination?: ComposeOptions["logDestination"];
  /** Replaces the Voice calls plugin (a fake ElevenLabs and fast model behind the real plugin). */
  voicePlugin?: Plugin | null;
  /** The call reaper's timings (short ones, to see it end a call the page left). */
  callReaper?: ComposeOptions["callReaper"];
  /** What `search_web` and `ask_web` fetch with (a fake: never the real providers). */
  webFetch?: ComposeOptions["webFetch"];
  updates?: ComposeOptions["updates"];
}): Promise<Manage> {
  const db = await throwawayDb();
  const dataDir = tempDir();
  const recordDir = path.join(dataDir, "claude-records");
  const harnessEnv: Record<string, string> = {};
  let fake: FakeHarness | null = null;
  let harnessPlugins: Plugin[] | undefined;
  if (o.mode === "fake") {
    fake = createFakeHarness({
      id: "claude",
      name: "Claude Code",
      defaultScript: (req) => fakeScripts.reply(`echo: ${req.prompt.split("\n")[0]!.slice(0, 60)}`),
    });
    harnessPlugins = [fakeHarnessPlugin(fake)];
  } else {
    // The wrapper sets the record dir itself: the plugin gives the CLI a clean environment.
    const wrapper = path.join(dataDir, "claude");
    writeFileSync(wrapper, `#!/bin/sh\nPOLVO_RECORD_DIR="${recordDir}" exec "${process.execPath}" "${RECORDING_CLAUDE}" "$@"\n`);
    chmodSync(wrapper, 0o755);
    chmodSync(FAKE_CURSOR, 0o755);
    harnessEnv.POLVO_CLAUDE_BIN = wrapper;
    harnessEnv.POLVO_CURSOR_BIN = FAKE_CURSOR;
  }
  // The pages port is picked again when another process took it before the listen.
  const { composed, urls } = await retryOnPortClash(async () => {
    const pagesPort = await freePort();
    const env = { ...stackEnv({ dbUrl: db.url, dataDir, pagesPort }), PATH: cleanPath(), ...o.env, ...harnessEnv };
    const composed = await compose(loadConfig(env), {
      env,
      ...(harnessPlugins ? { harnessPlugins } : {}),
      ...(o.extraPlugins ? { extraPlugins: o.extraPlugins } : {}),
      ...(o.pushSender ? { pushSender: o.pushSender } : {}),
      ...(o.logDestination ? { logDestination: o.logDestination } : {}),
      ...(o.voicePlugin !== undefined ? { voicePlugin: o.voicePlugin } : {}),
      ...(o.callReaper ? { callReaper: o.callReaper } : {}),
      ...(o.webFetch ? { webFetch: o.webFetch } : {}),
      ...(o.updates ? { updates: o.updates } : {}),
      engine: FAST_ENGINE,
      harnessProbe: () =>
        Promise.resolve([{ id: "claude", name: "Claude Code", installed: true, version: "0.0.0-fake", ready: true, hint: null }]),
      sseHeartbeatMs: 200,
      version: "0.0.0-contract",
    });
    const urls = await composed.start().catch(async (err: unknown) => {
      await composed.stop().catch(() => undefined);
      throw err;
    });
    return { composed, urls };
  });
  const c = new Client(urls.api);
  const { spaceId } = await setupOwner(c);

  // The web client's `fetch("/api/…")` goes to this server with the owner's cookie.
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("/api/")) return realFetch(input, init);
    const headers = { ...(init.headers as Record<string, string>), origin: ORIGIN, cookie: c.cookie };
    return realFetch(new URL(url, urls.api), { ...init, headers });
  });
  const state = (await import(/* @vite-ignore */ path.join(WEB, "state/activeSpace.ts"))) as { setActiveSpaceId(id: string): void };
  state.setActiveSpaceId(spaceId);

  return {
    c,
    spaceId,
    api: urls.api,
    voice: urls.voice ?? null,
    fake,
    composed,
    claudeRecords() {
      if (!existsSync(recordDir)) return [];
      return readdirSync(recordDir)
        .sort()
        .map((f) => JSON.parse(readFileSync(path.join(recordDir, f), "utf8")) as ClaudeRecord);
    },
    web: async <T>(rel: string) => (await import(/* @vite-ignore */ path.join(WEB, rel))) as T,
    async stop() {
      vi.unstubAllGlobals();
      await composed.stop();
      await db.drop();
      removeDir(dataDir);
    },
  };
}

/** The error a web client call rejects with (`ApiError` from `apps/web/src/api/client.ts`). */
export async function refusal(p: Promise<unknown>): Promise<Error & { status: number; code: string; details?: unknown }> {
  try {
    await p;
  } catch (err) {
    return err as Error & { status: number; code: string; details?: unknown };
  }
  throw new Error("expected a refusal");
}
