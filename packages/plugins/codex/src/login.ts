// Signing Codex in with a ChatGPT account from the plugins page (design §10, O-10): the engine's
// file sign-in (`FileLoginRecipe`, in the shape `@polvo/acp` declares) runs the Codex CLI the
// adapter bundles, `codex login --device-auth`, as the sign-in uid with `CODEX_HOME` a folder of
// the sign-in HOME. Codex prints a link and a one-time code; the owner opens the link and types
// the code there, nothing is pasted back. Codex then writes `auth.json` in `CODEX_HOME` and exits.
// The engine moves that file to `<stateDir>/codex/login/auth.json` (the run user's, 0600), and
// every run links `CODEX_HOME/auth.json` to it (profile.ts, `signInFile`): one real file, which a
// run's token refresh rewrites in place.
//
// Seen for real (codex 0.171.0, Linux, 25 November 2026, cancelled before the code was used): the
// output below with colours, the code in the shape `XXXX-XXXXX`, `auth.json.lock` and `log/` in
// CODEX_HOME while it waits, no TTY needed. Not run to the end: the token exchange's hosts (only
// auth.openai.com is assumed) and the file the end writes (`auth.json`, as spike 3 found it).
import { dirname, join, resolve } from "node:path";

import { loginEnv, plainText, type AcpLoginRecipe, type AcpLoginView } from "@polvo/acp";

import { CODEX_RECIPE_ID } from "./pin.js";

/**
 * The folder a space keeps its ChatGPT login in, relative to its harness state folder. Each run
 * makes it its group's to write (profile.ts, `codexHomes`): Codex saves a refreshed login beside
 * the link's target, with its lock file (#389).
 */
export const CODEX_LOGIN_DIR = "codex/login";
/** Where a space keeps its ChatGPT login, relative to its harness state folder. */
export const CODEX_LOGIN_STORE = `${CODEX_LOGIN_DIR}/auth.json`;
/**
 * The space's persistent CODEX_HOME, relative to its harness state folder (profile.ts). Sign-out
 * empties it: its log database holds token-shaped strings (spike 3; review M3).
 */
export const CODEX_HOME_STATE = "codex/home";
/** `CODEX_HOME` of the login command, inside the sign-in HOME. */
const LOGIN_CODEX_HOME = "codex-home";
/** The device page and the token endpoints. */
export const CODEX_LOGIN_HOSTS = ["auth.openai.com"];

/**
 * The Codex CLI the adapter bundles, from the adapter's entry: the installed tree is
 * `<node_modules>/@agentclientprotocol/codex-acp/dist/index.js` next to `<node_modules>/@openai/codex`
 * (the pin's lockfile hoists it).
 */
export function codexCliOf(adapterEntry: string): string {
  return resolve(dirname(adapterEntry), "..", "..", "..", "@openai", "codex", "bin", "codex.js");
}

/** Makes CODEX_HOME (Codex refuses one that is missing), then runs `$0 "$@"`: node and the CLI. */
const LOGIN_SCRIPT = 'mkdir -p -m 700 -- "$CODEX_HOME" && exec "$0" "$@"';

const DEVICE_URL = "https://auth.openai.com/codex/device";
/** The code is on the line after "Enter this one-time code". */
const CODE = /one-time code[^\n]*\n\s*([A-Z0-9]{4,6}-[A-Z0-9]{4,6})\s*$/m;
const FAILED = /^\s*(Error logging in|device auth (failed|timed out)|Device authorization (failed|expired)|device code login is not enabled)/im;

export const CODEX_LOGIN_FAILED =
  "Codex could not finish the sign-in (the code may have expired, or ChatGPT refused it). Start again to get a new code.";

/** Reads `codex login --device-auth`: the link and the code together, or a failure. */
export function codexLoginReader(): { push(chunk: string): AcpLoginView } {
  let text = "";
  return {
    push(chunk) {
      text += plainText(chunk);
      const code = CODE.exec(text)?.[1] ?? null;
      const link = code && text.includes(DEVICE_URL) ? { url: DEVICE_URL, state: "" } : null;
      return { link, awaitingCode: false, token: null, code: link ? code : null, failure: FAILED.test(text) ? CODEX_LOGIN_FAILED : null };
    },
  };
}

/**
 * The recipe. `node` runs the CLI's launcher (`apps/api` passes the node it runs on); `bin` is the
 * installed adapter's entry, as for runs. The credential store is forced to `file`: with a
 * keyring Codex would leave no file to move.
 */
export function codexLoginRecipe(o: { node: string }): AcpLoginRecipe {
  return {
    kind: "file",
    id: CODEX_RECIPE_ID,
    name: "Codex",
    hosts: CODEX_LOGIN_HOSTS,
    file: `${LOGIN_CODEX_HOME}/auth.json`,
    store: CODEX_LOGIN_STORE,
    // The store folder too: runs leave Codex's lock there, and a refresh cut short its temp file.
    signOutRemoves: [CODEX_HOME_STATE, CODEX_LOGIN_DIR],
    command: ({ bin, home, proxyUrl }) => ({
      bin: "/bin/sh",
      args: ["-c", LOGIN_SCRIPT, o.node, codexCliOf(bin), "-c", 'cli_auth_credentials_store="file"', "login", "--device-auth"],
      env: loginEnv(home, proxyUrl, { CODEX_HOME: join(home, LOGIN_CODEX_HOME) }),
    }),
    reader: codexLoginReader,
  };
}
