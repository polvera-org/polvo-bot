// The process entry: read the configuration, compose, listen, stop on a signal.
//
// Exit codes: 0 stopped cleanly, 1 failed while running or stopping, 2 bad configuration,
// 3 failed to boot (database unreachable, migration failed, a port taken).
//
// Development: `pnpm dev:api` (or `node --env-file=apps/api/.env apps/api/dist/main.js`).
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { errorMessage } from "@polvo/base";

import { compose } from "./compose.js";
import type { Composed } from "./compose.js";
import { ConfigError, loadConfig } from "./config.js";
import { onShutdownSignals } from "./logger.js";

const say = (line: string) => process.stdout.write(`${line}\n`);

export async function main(env: Record<string, string | undefined> = process.env): Promise<number> {
  let config;
  try {
    config = loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      return 2;
    }
    throw err;
  }

  let composed: Composed;
  let urls;
  try {
    composed = await compose(config, { env });
    urls = await composed.start();
  } catch (err) {
    process.stderr.write(`polvo could not start: ${errorMessage(err)}\n`);
    return 3;
  }

  // One clear line per listener.
  say(`polvo api      ${urls.api}`);
  say(`polvo pages    ${urls.pages}`);
  say(`polvo tools    ${urls.mcp} (MCP proxy, loopback only)`);
  if (urls.voice) say(`polvo voice    ${urls.voice} (ElevenLabs only, public at ${config.voice?.url ?? ""})`);
  say(`polvo open     ${config.publicUrl}`);
  if (config.isolation === "none")
    say(
      "polvo mode     UNSAFE: no isolation (POLVO_ISOLATION=none, POLVO_UNSAFE_NO_ISOLATION=1). Agents run as you, with your files, your logins and your network. Unset both to run isolated.",
    );

  return new Promise<number>((resolve) => {
    onShutdownSignals(() => composed.stop(), composed.deps.log, resolve);
  });
}

// Compare real paths: the homelab runs it through the /opt/polvo/current symlink, and Node
// resolves import.meta.url to the release folder behind it.
const entry = (() => {
  try {
    return pathToFileURL(realpathSync(process.argv[1] ?? "")).href;
  } catch {
    // ignore: no real path (run by a relative name that is gone): compare the name as given
    return pathToFileURL(process.argv[1] ?? "").href;
  }
})();
if (import.meta.url === entry) {
  const code = await main();
  process.exit(code);
}
