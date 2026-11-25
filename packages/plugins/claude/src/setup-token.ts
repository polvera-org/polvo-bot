// Signing in from the app: `claude setup-token` run on the server, read through a terminal, its
// link shown to the owner, the code they paste written back to it, the token it prints kept.
// Everything here is pure: the screen, the reader and the checks. The host (the engine's
// `harness-login`) spawns the CLI, owns the timers and stores the token.
//
// What `setup-token` does (read from the 2.1.325 binary and run up to its link on a Mac, on
// 2026-11-19; the pinned 2.1.322 was not at hand, a live run in the container is still owed):
//
// - It is an Ink app: it needs a terminal (`script` gives it one). Words are placed with cursor
//   moves (`ESC[<n>G`), not spaces, and later frames are drawn as cell differences, so the output
//   is read through a small terminal emulator (`createScreen`), never as a plain text stream.
// - It starts a listener on localhost for the browser's redirect and, on Linux with no DISPLAY
//   (the container), opens no browser and shows "Paste code here if prompted >" at once.
// - The link is printed for the manual flow: `https://claude.com/cai/oauth/authorize?...` with
//   `redirect_uri=https://platform.claude.com/oauth/code/callback`, `scope=user:inference`, PKCE
//   (S256) and a `state`. Wrapped to the terminal's width, and every piece is an OSC 8 hyperlink
//   whose target is the whole URL: the target is what is read.
// - The page at the redirect shows a code `<code>#<state>`; the CLI splits it on `#` and refuses
//   one without both parts ("OAuth error: Invalid code. ...", then "Press Enter to retry", which
//   starts over with a new link). Typed characters are echoed on the screen, so the screen holds
//   the code: it never leaves this process.
// - It exchanges the code at platform.claude.com, reads the profile at api.anthropic.com, then
//   prints "✓ Long-lived authentication token created successfully!", "Your OAuth token (valid
//   for 1 year):", the token (`sk-ant-oat01-…`) on its own line, and exits 0 half a second later.
// - A refusal is "OAuth error: <message>" on the screen.
import { delimiter } from "node:path";

import { ClaudeError } from "./errors.js";

/** Hosts the CLI reaches during `setup-token`: the token exchange, then the profile. */
export const SETUP_TOKEN_HOSTS = ["platform.claude.com", "api.anthropic.com"] as const;

/** Where the sign-in page may live: Claude's and the console's authorize pages. */
const AUTHORIZE_PAGES: readonly { host: string; path: string }[] = [
  { host: "claude.com", path: "/cai/oauth/authorize" },
  { host: "claude.ai", path: "/oauth/authorize" },
  { host: "platform.claude.com", path: "/oauth/authorize" },
  { host: "console.anthropic.com", path: "/oauth/authorize" },
];
/** Where the page sends the browser after a yes: a page that shows the code to copy. */
const MANUAL_REDIRECTS = [
  "https://platform.claude.com/oauth/code/callback",
  "https://console.anthropic.com/oauth/code/callback",
];
const MAX_URL = 2048;
const B64URL = /^[A-Za-z0-9_-]+$/;

export interface SignInLink {
  url: string;
  /** The `state` the code pasted back must end with. */
  state: string;
}

/** The `state` of an authorize query that asks exactly for the manual PKCE flow; else null. */
function stateOf(q: URLSearchParams): string | null {
  const one = (k: string) => (q.getAll(k).length === 1 ? (q.get(k) ?? "") : "");
  const b64 = (v: string, min: number) => B64URL.test(v) && v.length >= min && v.length <= 128;
  const ok =
    one("response_type") === "code" &&
    one("code_challenge_method") === "S256" &&
    MANUAL_REDIRECTS.includes(one("redirect_uri")) &&
    /^[0-9a-f-]{36}$/.test(one("client_id")) &&
    one("scope").split(" ").includes("user:inference") &&
    b64(one("code_challenge"), 32) &&
    b64(one("state"), 16);
  return ok ? one("state") : null;
}

/**
 * The sign-in link, when `raw` is exactly what `setup-token` prints: https on a known authorize
 * page, no credentials or port, the manual redirect, PKCE with S256 and a state. Null otherwise.
 */
export function signInLinkOf(raw: string): SignInLink | null {
  if (raw.length > MAX_URL || /\s/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    // ignore: not a URL, so not the sign-in link
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) return null;
  if (!AUTHORIZE_PAGES.some((p) => p.host === u.hostname && p.path === u.pathname)) return null;
  const state = stateOf(u.searchParams);
  if (!state) return null;
  return { url: u.toString(), state };
}

/** A token from `claude setup-token`: `sk-ant-oat01-` and its body. */
export const SETUP_TOKEN_RE = /^sk-ant-oat01-[A-Za-z0-9_-]{60,300}$/;
export const isSetupToken = (v: string): boolean => SETUP_TOKEN_RE.test(v);

export type SignInCodeCheck = { ok: true; code: string } | { ok: false; message: string };

const CODE_MAX = 1024;

/**
 * The code the owner pasted: `<code>#<state>`, base64url on both sides, the state the one of the
 * link this sign-in showed. Whitespace around it is dropped; anything else is refused before it
 * reaches the CLI. Messages never repeat what was pasted.
 */
export function checkSignInCode(raw: string, state: string): SignInCodeCheck {
  const code = raw.trim();
  const whole = "Paste the whole code from the Claude page: two parts joined by #.";
  if (!code) return { ok: false, message: whole };
  if (code.length > CODE_MAX) return { ok: false, message: "That is too long to be the code." };
  const parts = code.split("#");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, message: whole };
  if (!B64URL.test(parts[0]) || !B64URL.test(parts[1]) || parts[0].length < 8)
    return { ok: false, message: whole };
  if (parts[1] !== state)
    return {
      ok: false,
      message:
        "That code belongs to another sign-in. Open the link shown here, then paste the code it gives you.",
    };
  return { ok: true, code };
}

// ── The screen ────────────────────────────────────────────────────────────────────────────────

export interface Screen {
  /** Feeds output. Returns false once the screen refused more (too much output). */
  write(chunk: string): boolean;
  /** The rows, trailing spaces trimmed. */
  rows(): string[];
  /** Every OSC 8 hyperlink target seen, in order, without repeats. */
  links(): string[];
  /** True once more than the limit arrived: nothing written after that counts. */
  overflowed(): boolean;
}

export interface ScreenOptions {
  /** The terminal's width: where a row wraps. The command sets the same. */
  cols?: number;
  /** The terminal's height: absolute moves count from the last `rows` rows. */
  height?: number;
  /** Characters accepted in all. Default 1 MiB. */
  maxChars?: number;
  /** Rows kept in all. Default 2000. */
  maxRows?: number;
}

export const SCREEN_COLS = 1000;
export const SCREEN_ROWS = 200;

/** Where the cursor is and what the rows hold. */
interface Grid {
  cols: number;
  height: number;
  maxRows: number;
  rows: string[][];
  r: number;
  c: number;
  saved: [number, number];
}

const rowAt = (g: Grid, i: number): string[] => {
  while (g.rows.length <= i) g.rows.push([]);
  return g.rows[i]!;
};
const moveTo = (g: Grid, row: number, col = g.c) => {
  g.r = Math.max(0, Math.min(row, g.maxRows - 1));
  g.c = Math.max(0, Math.min(col, g.cols - 1));
  rowAt(g, g.r);
};
/** The first row absolute moves count from: the last `height` rows are the visible screen. */
const top = (g: Grid) => Math.max(0, g.rows.length - g.height);

function put(g: Grid, ch: string): void {
  if (g.c >= g.cols) moveTo(g, g.r + 1, 0);
  const row = rowAt(g, g.r);
  while (row.length < g.c) row.push(" ");
  row[g.c] = ch;
  g.c += 1;
}

function erase(g: Grid, final: "K" | "J" | "X", n: number, mode: number): void {
  const row = rowAt(g, g.r);
  if (final === "X") {
    for (let i = g.c; i < g.c + n && i < row.length; i++) row[i] = " ";
    return;
  }
  if (mode === 0) {
    row.length = Math.min(row.length, g.c);
    if (final === "J") g.rows.length = g.r + 1;
    return;
  }
  if (mode === 1) {
    for (let i = 0; i <= g.c && i < row.length; i++) row[i] = " ";
    if (final === "J") for (let i = top(g); i < g.r; i++) g.rows[i] = [];
    return;
  }
  if (final === "K") row.length = 0;
  else for (let i = top(g); i < g.rows.length; i++) g.rows[i] = [];
}

/** One CSI sequence (`body` is what follows `ESC [`). Colours and modes change nothing read. */
function csi(g: Grid, body: string): void {
  const final = body.slice(-1);
  const params = body.slice(0, -1);
  if (/^[?<>=!]/.test(params)) return;
  const nums = params.split(";").map((p) => (p === "" ? NaN : Number(p)));
  const n = (i: number) => (Number.isFinite(nums[i]!) && nums[i]! > 0 ? nums[i]! : 1);
  const mode = Number.isFinite(nums[0]!) ? nums[0]! : 0;
  const moves: Record<string, () => void> = {
    A: () => moveTo(g, g.r - n(0)),
    B: () => moveTo(g, g.r + n(0)),
    C: () => moveTo(g, g.r, g.c + n(0)),
    D: () => moveTo(g, g.r, g.c - n(0)),
    E: () => moveTo(g, g.r + n(0), 0),
    F: () => moveTo(g, g.r - n(0), 0),
    G: () => moveTo(g, g.r, n(0) - 1),
    "`": () => moveTo(g, g.r, n(0) - 1),
    H: () => moveTo(g, top(g) + n(0) - 1, n(1) - 1),
    f: () => moveTo(g, top(g) + n(0) - 1, n(1) - 1),
    d: () => moveTo(g, top(g) + n(0) - 1),
    K: () => erase(g, "K", 1, mode),
    J: () => erase(g, "J", 1, mode),
    X: () => erase(g, "X", n(0), 0),
  };
  moves[final]?.();
}

/** ESC and one character: save, restore, index, next line. Others change nothing read. */
function escape(g: Grid, ch: string): void {
  if (ch === "7") g.saved = [g.r, g.c];
  else if (ch === "8") moveTo(g, g.saved[0], g.saved[1]);
  else if (ch === "E") moveTo(g, g.r + 1, 0);
  else if (ch === "D") moveTo(g, g.r + 1);
  else if (ch === "M") moveTo(g, g.r - 1);
}

/** A plain character: control or printable. */
function plain(g: Grid, ch: string): void {
  if (ch === "\r") g.c = 0;
  else if (ch === "\n" || ch === "\v" || ch === "\f") moveTo(g, g.r + 1);
  else if (ch === "\b") moveTo(g, g.r, g.c - 1);
  else if (ch === "\t") moveTo(g, g.r, (Math.floor(g.c / 8) + 1) * 8);
  else if (ch >= " " && ch !== "\x7f" && !(ch >= "\x80" && ch <= "\x9f")) put(g, ch);
}

type ParseMode = "text" | "esc" | "csi" | "osc" | "string" | "charset";

/**
 * A small terminal: enough of VT100/xterm for an Ink app's output. Cursor moves (CUU, CUD, CUF,
 * CUB, CNL, CPL, CHA, CUP, VPA), erases (EL, ED, ECH), save/restore, carriage return, line feed,
 * autowrap; colours and modes are ignored; OSC 8 targets are kept; DCS/APC/PM/SOS strings are
 * skipped. Rows grow without scrolling away, so relative moves over the whole output stay right.
 */
export function createScreen(o: ScreenOptions = {}): Screen {
  const g: Grid = {
    cols: o.cols ?? SCREEN_COLS,
    height: o.height ?? SCREEN_ROWS,
    maxRows: o.maxRows ?? 2000,
    rows: [[]],
    r: 0,
    c: 0,
    saved: [0, 0],
  };
  const maxChars = o.maxChars ?? 1024 * 1024;
  const links: string[] = [];
  let total = 0;
  let over = false;
  // Parser state, kept across chunks.
  let mode: ParseMode = "text";
  let seq = "";
  let stEsc = false;

  const osc = (body: string) => {
    // OSC 8 ; params ; URI. An empty URI closes the link.
    const m = /^8;[^;]*;(.*)$/s.exec(body);
    if (m?.[1] && !links.includes(m[1])) links.push(m[1]);
  };
  /** Inside an OSC or a skipped string: ends at BEL or ESC \. True when it ended. */
  const stringEnds = (ch: string): boolean => {
    if (ch === "\x07") return true;
    if (stEsc) {
      stEsc = false;
      if (ch === "\\") return true;
      if (mode === "osc") seq += `\x1b${ch}`;
      return false;
    }
    if (ch === "\x1b") stEsc = true;
    else if (mode === "osc" && seq.length < 8192) seq += ch;
    return false;
  };

  const step = (ch: string): void => {
    switch (mode) {
      case "text":
        if (ch === "\x1b") mode = "esc";
        else plain(g, ch);
        return;
      case "esc":
        seq = "";
        stEsc = false;
        if (ch === "[") mode = "csi";
        else if (ch === "]") mode = "osc";
        else if ("P_^X".includes(ch)) mode = "string";
        else if ("()*+#".includes(ch)) mode = "charset";
        else {
          escape(g, ch);
          mode = "text";
        }
        return;
      case "charset":
        mode = "text";
        return;
      case "csi":
        seq += ch;
        if (ch >= "@" && ch <= "~") csi(g, seq);
        if ((ch >= "@" && ch <= "~") || seq.length > 64) mode = "text";
        return;
      case "osc":
      case "string":
        if (stringEnds(ch)) {
          if (mode === "osc") osc(seq);
          mode = "text";
        }
        return;
    }
  };

  return {
    write(chunk) {
      if (over) return false;
      total += chunk.length;
      if (total > maxChars) over = true;
      else for (const ch of chunk) step(ch);
      if (g.rows.length >= g.maxRows) over = true;
      return !over;
    },
    rows: () => g.rows.map((row) => row.join("").trimEnd()),
    links: () => [...links],
    overflowed: () => over,
  };
}

// ── Reading the screen ────────────────────────────────────────────────────────────────────────

export type SetupTokenFailure =
  "code_refused" | "account_on_hold" | "not_allowed" | "unexpected" | "failed";

/** What the owner reads for each failure. Never the CLI's own words: they are not shown as is. */
export const SETUP_TOKEN_FAILURES: Readonly<Record<SetupTokenFailure, string>> = {
  code_refused:
    "Claude did not accept that code. It may be incomplete, used already, or from an earlier try. Start again to get a new link.",
  account_on_hold:
    "Claude says this account is on hold, so it cannot make a token. Check the account on claude.ai.",
  not_allowed:
    "Your Claude organization does not allow a long-lived token here. Ask its admin, or paste a token instead.",
  unexpected:
    "Claude Code showed something polvo does not expect, so nothing was saved. Try again, or paste a token instead.",
  failed: "The sign-in did not finish, so nothing was saved. Start again to get a new link.",
};

export interface SetupTokenView {
  /** The checked sign-in link, once shown. */
  link: SignInLink | null;
  /** The CLI waits for the code. */
  awaitingCode: boolean;
  /** The token, once printed and checked. */
  token: string | null;
  /** Set when the screen says it failed, or shows what is not expected. */
  failure: SetupTokenFailure | null;
}

const TOKEN_ANYWHERE = /sk-ant-[A-Za-z0-9_-]*/g;

/** The view of the screen so far. Fails closed: a link or token that does not check is a failure. */
export function readSetupToken(screen: Screen): SetupTokenView {
  const rows = screen.rows();
  const text = rows.join("\n");
  const view: SetupTokenView = { link: null, awaitingCode: false, token: null, failure: null };
  if (screen.overflowed()) return { ...view, failure: "unexpected" };

  // The link: OSC 8 targets first (whole, whatever the wrap), then the text itself.
  const candidates = [...screen.links(), ...(text.match(/https:\/\/[^\s]+/g) ?? [])].filter((l) =>
    /oauth\/authorize/.test(l),
  );
  const links = [...new Set(candidates.map((l) => signInLinkOf(l)).filter((l) => l !== null))];
  const distinct = [...new Set(links.map((l) => l.url))];
  if (candidates.length > 0 && distinct.length === 0) return { ...view, failure: "unexpected" };
  // A retry draws a second link; this flow never retries, so two links mean something else.
  if (distinct.length > 1) return { ...view, failure: "unexpected" };
  view.link = links[0] ?? null;
  view.awaitingCode = view.link !== null && /Paste code here/.test(text);

  const okRow = rows.findIndex((row) => /token created successfully/.test(row));
  if (okRow >= 0) {
    const found = new Set(rows.slice(okRow + 1).flatMap((row) => row.match(TOKEN_ANYWHERE) ?? []));
    const [token] = [...found];
    if (found.size !== 1 || !token || !isSetupToken(token))
      return { ...view, failure: "unexpected" };
    view.token = token;
    return view;
  }

  const error = rows.find((row) => /^\s*OAuth error:/.test(row));
  const refusedUpFront = /setup-token creates a long-lived/.test(text);
  if (refusedUpFront) view.failure = "not_allowed";
  else if (error) view.failure = failureOf(error);
  return view;
}

function failureOf(row: string): SetupTokenFailure {
  if (/wasn't accepted|Invalid code|Invalid authorization code|Token exchange failed/i.test(row))
    return "code_refused";
  if (/on hold/i.test(row)) return "account_on_hold";
  if (/organization|policy|not permit|revoked|not shown/i.test(row)) return "not_allowed";
  return "failed";
}

// ── The command ───────────────────────────────────────────────────────────────────────────────

/** util-linux `script`: the image has it (Debian's bsdutils). It gives the CLI a terminal. */
export const SCRIPT_BIN = "/usr/bin/script";

export interface SetupTokenCommandInput {
  /** The pinned CLI (`/opt/polvo-harness/claude/current/claude`). */
  bin: string;
  /** A fresh, empty folder of the sign-in user's: HOME and TMPDIR. */
  home: string;
  /** The egress proxy with this sign-in's grant in it; null: no proxy (tests). */
  proxyUrl: string | null;
  /** Tests: another `script`. */
  scriptBin?: string;
}

/**
 * `script` running `claude setup-token` in a terminal of SCREEN_COLS by SCREEN_ROWS (wide enough
 * that nothing the reader needs wraps). The env is built from nothing: no credential, no host
 * variable, no DISPLAY or BROWSER (so no browser is tried), updates off, nonessential traffic off.
 * The binary goes through the env, never into the shell's text.
 */
export function setupTokenCommand(o: SetupTokenCommandInput): {
  bin: string;
  args: string[];
  env: Record<string, string>;
} {
  if (!o.bin.startsWith("/") || /[\0\n\r]/.test(o.bin))
    throw new ClaudeError("bad_path", "setup-token: the CLI path must be absolute");
  const env: Record<string, string> = {
    PATH: ["/usr/bin", "/bin"].join(delimiter),
    HOME: o.home,
    TMPDIR: o.home,
    SHELL: "/bin/sh",
    LANG: "C.UTF-8",
    TERM: "xterm-256color",
    COLUMNS: String(SCREEN_COLS),
    LINES: String(SCREEN_ROWS),
    DISABLE_AUTOUPDATER: "1",
    DISABLE_UPDATES: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    NODE_DISABLE_COMPILE_CACHE: "1",
    POLVO_SETUP_BIN: o.bin,
  };
  if (o.proxyUrl)
    Object.assign(env, {
      HTTPS_PROXY: o.proxyUrl,
      https_proxy: o.proxyUrl,
      HTTP_PROXY: o.proxyUrl,
      http_proxy: o.proxyUrl,
    });
  const inner = `stty cols ${SCREEN_COLS} rows ${SCREEN_ROWS} 2>/dev/null; exec "$POLVO_SETUP_BIN" setup-token`;
  return {
    bin: o.scriptBin ?? SCRIPT_BIN,
    args: ["--quiet", "--return", "--flush", "--echo", "never", "--command", inner, "/dev/null"],
    env,
  };
}

/** What is written to the CLI for a checked code: the code, then Enter on its own. */
export const codeKeystrokes = (code: string): string[] => [code, "\r"];
