// The ChatGPT sign-in recipe: the exact command (no secret, CODEX_HOME inside the sign-in HOME,
// the bundled CLI found from the adapter's entry), and the reader on the output Codex 0.171.0
// printed on Linux (the code replaced).
import { describe, expect, it } from "vitest";

import { CODEX_HOME_STATE, CODEX_LOGIN_DIR, CODEX_LOGIN_FAILED, CODEX_LOGIN_STORE, codexCliOf, codexLoginReader, codexLoginRecipe } from "../src/index.js";

const ESC = String.fromCharCode(27);
const c = (n: number, s: string) => `${ESC}[${n}m${s}${ESC}[0m`;
const OUTPUT = [
  "",
  `Welcome to Codex [v${c(90, "0.171.0")}]`,
  c(90, "OpenAI's command-line coding agent"),
  "",
  "Follow these steps to sign in with ChatGPT using device code authorization:",
  "",
  "1. Open this link in your browser and sign in to your account",
  `   ${c(94, "https://auth.openai.com/codex/device")}`,
  "",
  `2. Enter this one-time code ${c(90, "(expires in 15 minutes)")}`,
  `   ${c(94, "7QRS-TUVW8")}`,
  "",
  c(90, "Continue only if you started this login in Codex. If a website or another person gave you this code, cancel."),
  "",
].join("\n");

const ENTRY = "/opt/polvo-harness/codex/current/node_modules/@agentclientprotocol/codex-acp/dist/index.js";

describe("codexLoginRecipe", () => {
  it("runs the bundled CLI's device login with CODEX_HOME in the sign-in HOME, env from nothing", () => {
    expect(codexCliOf(ENTRY)).toBe("/opt/polvo-harness/codex/current/node_modules/@openai/codex/bin/codex.js");
    const r = codexLoginRecipe({ node: "/usr/local/bin/node" });
    expect(r).toMatchObject({ kind: "file", id: "codex", file: "codex-home/auth.json", store: CODEX_LOGIN_STORE });
    // Sign-out empties the persistent CODEX_HOME too: its logs hold token-shaped strings (review M3).
    // And the store folder: runs write Codex's lock and refresh temp files there (#389).
    expect(r.signOutRemoves).toEqual([CODEX_HOME_STATE, CODEX_LOGIN_DIR]);
    expect(CODEX_LOGIN_DIR).toBe("codex/login");
    expect(CODEX_LOGIN_STORE).toBe(`${CODEX_LOGIN_DIR}/auth.json`);
    expect(CODEX_HOME_STATE).toBe("codex/home");
    expect("checkCode" in r).toBe(false);
    expect(r.hosts).toEqual(["auth.openai.com"]);
    const cmd = r.command({ bin: ENTRY, home: "/data/harness-login/home-x", proxyUrl: "http://polvo:t@127.0.0.1:4422" });
    expect(cmd.bin).toBe("/bin/sh");
    expect(cmd.args.slice(2)).toEqual([
      "/usr/local/bin/node",
      "/opt/polvo-harness/codex/current/node_modules/@openai/codex/bin/codex.js",
      "-c",
      'cli_auth_credentials_store="file"',
      "login",
      "--device-auth",
    ]);
    expect(cmd.env).toMatchObject({
      HOME: "/data/harness-login/home-x",
      CODEX_HOME: "/data/harness-login/home-x/codex-home",
      HTTPS_PROXY: "http://polvo:t@127.0.0.1:4422",
      PATH: "/usr/bin:/bin",
    });
    expect(Object.keys(cmd.env).sort()).toEqual(
      ["CODEX_HOME", "HOME", "HTTPS_PROXY", "HTTP_PROXY", "LANG", "NO_COLOR", "PATH", "TERM", "TMPDIR", "http_proxy", "https_proxy"].sort(),
    );
    expect(r.command({ bin: ENTRY, home: "/h", proxyUrl: null }).env.HTTPS_PROXY).toBeUndefined();
  });

  it("reads the link and the one-time code together, in pieces, through the colours", () => {
    const reader = codexLoginReader();
    const half = OUTPUT.indexOf("2. Enter");
    expect(reader.push(OUTPUT.slice(0, half))).toMatchObject({ link: null, code: null, failure: null });
    expect(reader.push(OUTPUT.slice(half))).toEqual({
      link: { url: "https://auth.openai.com/codex/device", state: "" },
      awaitingCode: false,
      token: null,
      code: "7QRS-TUVW8",
      failure: null,
    });
  });

  it("a failure reads as the fixed sentence, never Codex's words", () => {
    const reader = codexLoginReader();
    reader.push(OUTPUT);
    expect(reader.push("Error logging in with device code: device auth timed out after 15 minutes\n").failure).toBe(CODEX_LOGIN_FAILED);
  });
});
