// Signing Antigravity in with a Google account from the plugins page: the engine's file sign-in
// (`FileLoginRecipe`, in the shape `@polvo/acp` declares) runs agy's own sign-in,
// `agy acp --login --gemini-dir <sign-in HOME>`, as the sign-in uid. agy prints a Google link and
// waits for the owner to paste back the authorization code, or the whole address of the page
// Google sent them to (`https://antigravity.google/oauth-callback?code=…&state=…`); it exchanges
// it and writes `antigravity-cli/antigravity-oauth-token` in the gemini dir, then exits. The engine
// moves that file to `<stateDir>/antigravity/signin/antigravity-oauth-token` (the run user's,
// 0600), and every run links its own gemini dir's token file to it (`antigravityLinks`).
//
// Seen for real (agy 1.5.17, Linux, 25 November 2026, no login completed): the link and prompt
// below, read from a pipe (no TTY needed); stdin closed → "login cancelled: no authorization code
// was entered", exit 1; a made-up code → "couldn't log in: token exchange failed: …", exit 1. The
// token endpoint is oauth2.googleapis.com (in the binary); the hosts after the exchange and the
// file a finished login writes (taken from spike 3, A1) were not seen.
import { loginEnv, plainText, type AcpLoginRecipe, type AcpLoginView } from "@polvo/acp";

import { AGY_AUTO_UPDATE_OFF, AGY_TOKEN_FILE, ANTIGRAVITY_ID, ANTIGRAVITY_LOGIN_STORE } from "./profile.js";

/**
 * The token exchange (oauth2.googleapis.com), the account's profile (www.googleapis.com) and,
 * read not seen, the Code Assist set-up agy may call once signed in. The link itself is opened in
 * the owner's browser, not by agy.
 */
export const ANTIGRAVITY_LOGIN_HOSTS = ["oauth2.googleapis.com", "www.googleapis.com", "daily-cloudcode-pa.googleapis.com"];

const AUTH_URL = "https://accounts.google.com/o/oauth2/auth";
const CALLBACK = "https://antigravity.google/oauth-callback";
const PROMPT = /paste the authorization code/i;
const FAILED = /^\s*(couldn't log in|login cancelled)/im;

export const ANTIGRAVITY_LOGIN_FAILED =
  "Google did not accept that code, or the sign-in was cancelled. Start again to get a new link.";
const PASTE_HELP = "Paste the code from Google's page, or the whole address of the page you landed on.";

/** agy's link, checked: Google's consent page, sending back to agy's callback, with a state. */
function linkOf(text: string): { url: string; state: string } | null {
  const raw = text.split(/\s+/).find((w) => w.startsWith(`${AUTH_URL}?`));
  if (!raw) return null;
  const url = new URL(raw);
  const state = url.searchParams.get("state");
  if (url.searchParams.get("redirect_uri") !== CALLBACK || !state) return null;
  return { url: raw, state };
}

/** Reads `agy acp --login`: the link once it waits for the code, or a failure. */
export function antigravityLoginReader(): { push(chunk: string): AcpLoginView } {
  let text = "";
  return {
    push(chunk) {
      text += plainText(chunk);
      return {
        link: linkOf(text),
        awaitingCode: PROMPT.test(text),
        token: null,
        code: null,
        failure: FAILED.test(text) ? ANTIGRAVITY_LOGIN_FAILED : null,
      };
    },
  };
}

/**
 * The pasted answer: the callback address, which must carry this sign-in's state (sent whole: agy
 * reads the code from it), or the bare code. A bare code cannot be matched to the link here; agy's
 * exchange only works for the code of its own link (PKCE). The message never repeats it.
 */
export function checkAntigravityCode(raw: string, state: string): { ok: true; code: string } | { ok: false; message: string } {
  const v = raw.trim();
  if (v.startsWith("https://")) {
    let url: URL;
    try {
      url = new URL(v);
    } catch {
      // ignore: not an address, said below
      return { ok: false, message: PASTE_HELP };
    }
    if (`${url.origin}${url.pathname}` !== CALLBACK || !url.searchParams.get("code")) return { ok: false, message: PASTE_HELP };
    if (url.searchParams.get("state") !== state) return { ok: false, message: "That address belongs to another sign-in. Start again to get a new link." };
    return { ok: true, code: v };
  }
  return /^[\w/.-]{10,512}$/.test(v) ? { ok: true, code: v } : { ok: false, message: PASTE_HELP };
}

export const antigravityLoginRecipe: AcpLoginRecipe = {
  kind: "file",
  id: ANTIGRAVITY_ID,
  name: "Antigravity",
  hosts: ANTIGRAVITY_LOGIN_HOSTS,
  file: `antigravity-cli/${AGY_TOKEN_FILE}`,
  store: ANTIGRAVITY_LOGIN_STORE,
  // `bin`: the installed `agy`. The gemini dir is the sign-in HOME itself.
  command: ({ bin, home, proxyUrl }) => ({
    bin,
    args: ["acp", "--login", "--gemini-dir", home],
    env: loginEnv(home, proxyUrl, { ...AGY_AUTO_UPDATE_OFF }),
  }),
  reader: antigravityLoginReader,
  checkCode: checkAntigravityCode,
  // A pipe, not a terminal: agy reads a line.
  keystrokes: (code) => [code, "\n"],
};
