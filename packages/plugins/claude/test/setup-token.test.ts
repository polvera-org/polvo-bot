// `claude setup-token` read through the screen. `link-80`, `link-wide` and `invalid-code` are real
// output of the 2.1.325 CLI in a terminal (80 and 1000 columns; the second typed "notacode" and
// pressed Enter), with the PKCE challenge and state replaced by fake values of the same shape.
// `success` and `refused` are built from the same screens and the CLI's own strings, because a
// real token is never recorded: `success` draws the token as a cell difference (part of it was
// already on the row) to prove the reader rebuilds a line Ink drew in pieces. Tokens and codes are
// fake.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  checkSignInCode,
  codeKeystrokes,
  createScreen,
  isSetupToken,
  readSetupToken,
  SCREEN_COLS,
  setupTokenCommand,
  signInLinkOf,
  SETUP_TOKEN_FAILURES,
} from "../src/setup-token.js";
import { fixture } from "./support.js";

const FAKE_STATE = "FAKEstateFAKEstateFAKEstateFAKEstateFAKE000";
const FAKE_TOKEN = `sk-ant-oat01-${"FAKEtokenFAKEtoken-_".repeat(5).slice(0, 93)}AA`;
const LINK =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=FAKEchallengeFAKEchallengeFAKEchallenge0000&code_challenge_method=S256&state=" +
  FAKE_STATE;

const recorded = (name: string) => readFileSync(fixture(`setup-token-${name}.ansi`), "latin1");
/** The fixtures are bytes; the screen reads text. */
const utf8 = (name: string) => Buffer.from(recorded(name), "latin1").toString("utf8");

function screenOf(text: string, chunk = 0) {
  const s = createScreen();
  if (!chunk) s.write(text);
  else for (let i = 0; i < text.length; i += chunk) s.write(text.slice(i, i + chunk));
  return s;
}

describe("the sign-in link", () => {
  it("is read whole from the OSC 8 targets though the 80-column screen wraps it", () => {
    const view = readSetupToken(screenOf(utf8("link-80")));
    expect(view.link).toEqual({ url: LINK, state: FAKE_STATE });
    expect(view.awaitingCode).toBe(true);
    expect(view.token).toBeNull();
    expect(view.failure).toBeNull();
  });

  it("is the same on a wide screen, and when the output arrives a few bytes at a time", () => {
    for (const chunk of [0, 1, 7, 64]) {
      const view = readSetupToken(screenOf(utf8("link-wide"), chunk));
      expect(view.link?.url).toBe(LINK);
      expect(view.awaitingCode).toBe(true);
    }
  });

  it("the words placed by cursor moves read as words", () => {
    const rows = screenOf(utf8("link-wide")).rows();
    expect(rows).toContain(" Paste code here if prompted >");
    expect(
      rows.some((r) =>
        r.includes("This will guide you through long-lived (1-year) auth token setup"),
      ),
    ).toBe(true);
  });

  it("accepts only https on Claude's authorize pages with the manual redirect, PKCE and a state", () => {
    expect(signInLinkOf(LINK)).toEqual({ url: LINK, state: FAKE_STATE });
    const swap = (from: string, to: string) => LINK.replace(from, to);
    for (const bad of [
      swap("https://", "http://"),
      swap("claude.com/cai", "claude.com.evil.example/cai"),
      swap("https://claude.com", "https://evil.example"),
      swap("https://claude.com", "https://user:pw@claude.com"),
      swap("https://claude.com", "https://claude.com:8443"),
      swap("/cai/oauth/authorize", "/oauth/authorize/../../redirect"),
      swap("platform.claude.com%2Foauth%2Fcode%2Fcallback", "evil.example%2Fcb"),
      swap("S256", "plain"),
      swap("user%3Ainference", "user%3Aprofile"),
      swap(`&state=${FAKE_STATE}`, ""),
      swap(`state=${FAKE_STATE}`, "state=short"),
      `${LINK}&state=${FAKE_STATE}`,
      `${LINK}#frag`,
      `${LINK} `,
      `${LINK}${"a".repeat(2048)}`,
      "javascript:alert(1)",
      "not a url",
    ])
      expect(signInLinkOf(bad), bad).toBeNull();
  });

  it("fails closed when the screen shows an authorize link that does not check", () => {
    const evil = LINK.replace("https://claude.com", "https://evil.example");
    const s = createScreen();
    s.write(`\x1b]8;;${evil}\x07${evil}\x1b]8;;\x07\r\n Paste code here if prompted >\r\n`);
    expect(readSetupToken(s)).toMatchObject({ link: null, failure: "unexpected" });
  });

  it("fails closed on two different links (this flow never retries)", () => {
    const other = LINK.replace(FAKE_STATE, "OTHERstateOTHERstateOTHERstate");
    const s = createScreen();
    s.write(`\x1b]8;;${LINK}\x07x\x1b]8;;\x07\r\n\x1b]8;;${other}\x07y\x1b]8;;\x07\r\n`);
    expect(readSetupToken(s).failure).toBe("unexpected");
  });
});

describe("the token", () => {
  it("is read from the success screen even when Ink drew its line in pieces", () => {
    const view = readSetupToken(screenOf(utf8("success")));
    expect(view.token).toBe(FAKE_TOKEN);
    expect(view.failure).toBeNull();
    expect(screenOf(utf8("success")).rows()).toContain(` ${FAKE_TOKEN}`);
  });

  it("is the same whatever the chunking", () => {
    for (const chunk of [1, 3, 100])
      expect(readSetupToken(screenOf(utf8("success"), chunk)).token).toBe(FAKE_TOKEN);
  });

  it("must have the setup-token shape, and be the only one: anything else fails closed", () => {
    const ok =
      "\r\n ✓ Long-lived authentication token created successfully!\r\n Your OAuth token (valid for 1 year):\r\n";
    const read = (rest: string) => readSetupToken(screenOf(ok + rest));
    expect(read(` ${FAKE_TOKEN}\r\n`).token).toBe(FAKE_TOKEN);
    for (const bad of [
      " sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE\r\n",
      " sk-ant-oat01-short\r\n",
      ` ${FAKE_TOKEN}\r\n ${FAKE_TOKEN.replace("FAKE", "EKAF")}\r\n`,
      " (nothing)\r\n",
    ])
      expect(read(bad)).toMatchObject({ token: null, failure: "unexpected" });
    expect(isSetupToken(FAKE_TOKEN)).toBe(true);
    expect(isSetupToken(`${FAKE_TOKEN}\n`)).toBe(false);
  });

  it("is not read before the success line", () => {
    expect(readSetupToken(screenOf(` ${FAKE_TOKEN}\r\n`)).token).toBeNull();
  });
});

describe("failures", () => {
  it("a code the CLI refuses as malformed, and one Claude refused, read as a refused code", () => {
    expect(readSetupToken(screenOf(utf8("invalid-code"))).failure).toBe("code_refused");
    expect(readSetupToken(screenOf(utf8("refused"))).failure).toBe("code_refused");
  });

  it("other OAuth errors and the policy refusal map to fixed messages", () => {
    const err = (m: string) => readSetupToken(screenOf(`\r\n OAuth error: ${m}\r\n`)).failure;
    expect(err("Your account is on hold.")).toBe("account_on_hold");
    expect(err("Couldn't verify your organization's settings. The token was not shown.")).toBe(
      "not_allowed",
    );
    expect(err("socket hang up")).toBe("failed");
    expect(
      readSetupToken(
        screenOf(
          "setup-token creates a long-lived Claude.ai subscription token, which this policy does not permit.\n",
        ),
      ).failure,
    ).toBe("not_allowed");
    for (const m of Object.values(SETUP_TOKEN_FAILURES)) expect(m).not.toMatch(/sk-ant|#/);
  });

  it("too much output fails closed", () => {
    const s = createScreen({ maxChars: 100 });
    expect(s.write("x".repeat(101))).toBe(false);
    expect(readSetupToken(s).failure).toBe("unexpected");
  });
});

describe("the code the owner pastes", () => {
  const code = `FAKEcodeFAKEcode1234#${FAKE_STATE}`;

  it("is two base64url parts joined by #, the second the link's state; spaces around are dropped", () => {
    expect(checkSignInCode(`  ${code}\n`, FAKE_STATE)).toEqual({ ok: true, code });
  });

  it("anything else is refused with a message that does not repeat it", () => {
    for (const bad of [
      "",
      "FAKEcodeFAKEcode1234",
      `FAKEcodeFAKEcode1234#${FAKE_STATE}#x`,
      `#${FAKE_STATE}`,
      `FAKE code#${FAKE_STATE}`,
      `FAKEcode;rm -rf /#${FAKE_STATE}`,
      `FAKEcode\x1b[2J#${FAKE_STATE}`,
      `FAKEcodeFAKEcode1234\r#${FAKE_STATE}`,
      `${"a".repeat(1100)}#${FAKE_STATE}`,
    ]) {
      const r = checkSignInCode(bad, FAKE_STATE);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
      if (!r.ok) expect(r.message).not.toContain("FAKEcode");
    }
    const other = checkSignInCode(`FAKEcodeFAKEcode1234#OTHERstateOTHERstate`, FAKE_STATE);
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.message).toMatch(/another sign-in/);
  });

  it("is typed, then Enter on its own", () => {
    expect(codeKeystrokes(code)).toEqual([code, "\r"]);
  });
});

describe("the command", () => {
  it("runs the CLI under script in a wide terminal, with an env built from nothing", () => {
    const c = setupTokenCommand({
      bin: "/opt/polvo-harness/claude/current/claude",
      home: "/var/lib/polvo/harness-login/home-x",
      proxyUrl: "http://polvo:grant@127.0.0.1:4422",
    });
    expect(c.bin).toBe("/usr/bin/script");
    expect(c.args.slice(0, 6)).toEqual([
      "--quiet",
      "--return",
      "--flush",
      "--echo",
      "never",
      "--command",
    ]);
    expect(c.args[6]).toBe(
      `stty cols ${SCREEN_COLS} rows 200 2>/dev/null; exec "$POLVO_SETUP_BIN" setup-token`,
    );
    expect(c.args[7]).toBe("/dev/null");
    expect(c.env).toMatchObject({
      HOME: "/var/lib/polvo/harness-login/home-x",
      TMPDIR: "/var/lib/polvo/harness-login/home-x",
      POLVO_SETUP_BIN: "/opt/polvo-harness/claude/current/claude",
      DISABLE_UPDATES: "1",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      HTTPS_PROXY: "http://polvo:grant@127.0.0.1:4422",
    });
    // No credential, no way to a browser, nothing of the host.
    for (const k of [
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_API_KEY",
      "BROWSER",
      "DISPLAY",
      "WAYLAND_DISPLAY",
      "SSH_CONNECTION",
      "USER",
      "CI",
    ])
      expect(c.env).not.toHaveProperty(k);
    expect(Object.keys(c.env).sort()).toEqual(
      [
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
        "COLUMNS",
        "DISABLE_AUTOUPDATER",
        "DISABLE_UPDATES",
        "HOME",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "LANG",
        "LINES",
        "NODE_DISABLE_COMPILE_CACHE",
        "PATH",
        "POLVO_SETUP_BIN",
        "SHELL",
        "TERM",
        "TMPDIR",
        "http_proxy",
        "https_proxy",
      ].sort(),
    );
  });

  it("refuses a relative CLI path", () => {
    expect(() => setupTokenCommand({ bin: "claude", home: "/h", proxyUrl: null })).toThrow(
      /absolute/,
    );
  });
});
