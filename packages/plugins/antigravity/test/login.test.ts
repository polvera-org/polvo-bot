// The Google sign-in recipe: agy's own `acp --login` with the sign-in HOME as its gemini dir, the
// reader on the output agy 1.5.17 printed on Linux (PKCE challenge and state replaced), and the
// check of what the owner pastes back.
import { describe, expect, it } from "vitest";

import {
  ANTIGRAVITY_LOGIN_FAILED,
  ANTIGRAVITY_LOGIN_STORE,
  antigravityLoginReader,
  antigravityLoginRecipe,
  checkAntigravityCode,
} from "../src/index.js";

const STATE = "Zm9vYmFyc3RhdGU";
const LINK =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com" +
  "&code_challenge=CHALLENGE&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback" +
  `&response_type=code&scope=openid&state=${STATE}`;
const OUTPUT = `Open this link in a browser to log in with Google:\n\n  ${LINK}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`;

describe("antigravityLoginRecipe", () => {
  it("runs `agy acp --login` with the sign-in HOME as its gemini dir, the updater off, env from nothing", () => {
    const r = antigravityLoginRecipe;
    expect(r).toMatchObject({ kind: "file", id: "antigravity", file: "antigravity-cli/antigravity-oauth-token", store: ANTIGRAVITY_LOGIN_STORE });
    expect(ANTIGRAVITY_LOGIN_STORE).toBe("antigravity/signin/antigravity-oauth-token");
    const cmd = r.command({ bin: "/opt/polvo-harness/antigravity/current/agy", home: "/data/harness-login/home-x", proxyUrl: "http://polvo:t@127.0.0.1:4422" });
    expect(cmd).toMatchObject({
      bin: "/opt/polvo-harness/antigravity/current/agy",
      args: ["acp", "--login", "--gemini-dir", "/data/harness-login/home-x"],
    });
    expect(cmd.env).toMatchObject({ HOME: "/data/harness-login/home-x", AGY_CLI_DISABLE_AUTO_UPDATE: "true", HTTPS_PROXY: "http://polvo:t@127.0.0.1:4422" });
    expect(r.keystrokes?.("abc")).toEqual(["abc", "\n"]);
  });

  it("reads the link and its state once agy waits for the code; a cut link is not taken early", () => {
    const reader = antigravityLoginReader();
    const cut = OUTPUT.indexOf("&scope");
    expect(reader.push(OUTPUT.slice(0, cut)).awaitingCode).toBe(false);
    expect(reader.push(OUTPUT.slice(cut))).toEqual({ link: { url: LINK, state: STATE }, awaitingCode: true, token: null, code: null, failure: null });
  });

  it("a link to another callback is not shown; agy's failure reads as the fixed sentence", () => {
    expect(antigravityLoginReader().push(OUTPUT.replace("antigravity.google", "evil.example")).link).toBeNull();
    const reader = antigravityLoginReader();
    reader.push(OUTPUT);
    expect(reader.push(`couldn't log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\n`).failure).toBe(ANTIGRAVITY_LOGIN_FAILED);
  });

  it("takes the callback address with this sign-in's state, or a bare code; refuses the rest", () => {
    const back = `https://antigravity.google/oauth-callback?code=4/0AbCdEf&state=${STATE}`;
    expect(checkAntigravityCode(`  ${back}\n`, STATE)).toEqual({ ok: true, code: back });
    expect(checkAntigravityCode("4/0AbCdEf-ghIJ_kl", STATE)).toEqual({ ok: true, code: "4/0AbCdEf-ghIJ_kl" });
    const other = checkAntigravityCode(back.replace(STATE, "other"), STATE);
    expect(other).toMatchObject({ ok: false, message: expect.stringMatching(/another sign-in/) });
    for (const bad of ["https://evil.example/oauth-callback?code=x&state=" + STATE, "https://antigravity.google/oauth-callback?state=" + STATE, "short", "has spaces in it"]) {
      const r = checkAntigravityCode(bad, STATE);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).not.toContain(STATE);
    }
  });
});
