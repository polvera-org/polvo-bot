// How a run is signed in. Two ways, chosen by what the host passes (as the Claude plugin):
//
// apiKey  A Cursor API key (Cursor Dashboard > API Keys), stored as the plugin's secret and put
//         in the child env as CURSOR_API_KEY. HOME stays the space's harness HOME. Read from the
//         2025.09.12 bundle: the CLI exchanges the key for tokens and WRITES them to its credential
//         store under HOME, so a key run must never use the developer's real HOME, or it would
//         replace the developer's own Cursor login.
// login   In development (POLVO_ISOLATION=none). The current user's own `cursor-agent login`: the
//         tokens live under the user's HOME (a file or the login keychain), so the child gets the
//         real HOME, USER and LOGNAME. Nothing else of the user's environment is passed.
export const API_KEY_ENV = "CURSOR_API_KEY";

export type CursorAuth =
  | { kind: "apiKey"; value: string }
  | { kind: "login"; home: string; user: string }
  | { kind: "none" };

/**
 * How the harness gets a run's sign-in: lent to `fn` for the length of the call, never returned.
 * A stored key lives only inside `ctx.secrets.use`, whose guard refuses a callback result that
 * carries it; so spawning the child and probing the CLI run inside `fn`.
 */
export type AuthLender = <T>(fn: (auth: CursorAuth) => Promise<T>) => Promise<T>;

/** A lender of a fixed sign-in: a development login, none, or a key in tests. */
export const fixedAuth =
  (auth: CursorAuth): AuthLender =>
  (fn) =>
    fn(auth);

export const hasKeyEnv = (env: Record<string, string>): boolean => Boolean(env[API_KEY_ENV]);

/** The variables `auth` adds to the child env. Only HOME, USER, LOGNAME or the key. */
export function authEnv(auth: CursorAuth): Record<string, string> {
  switch (auth.kind) {
    case "apiKey":
      return { [API_KEY_ENV]: auth.value };
    case "login":
      return { HOME: auth.home, USER: auth.user, LOGNAME: auth.user };
    case "none":
      return {};
  }
}

export const NOT_SIGNED_IN =
  "Cursor is not signed in: run `cursor-agent login` in a terminal, or paste a Cursor API key in the Cursor plugin settings.";

/**
 * Sign-in state from `cursor-agent status` output. 2025.09.12 prints "Logged in", "Not logged in"
 * or "Partially authenticated ..." (verified: "Not logged in" on this machine). Newer versions may
 * print the account; nothing of the output is ever kept or shown.
 */
export function parseSignedIn(stdout: string): boolean | null {
  // eslint-disable-next-line no-control-regex
  const text = stdout.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  if (/not logged in|not authenticated|partially authenticated/i.test(text)) return false;
  if (/\blogged in\b|login successful|authenticated/i.test(text)) return true;
  return null;
}

/** What the CLI writes to stderr when a run starts signed out (read from the 2025.09.12 bundle). */
export const SIGNED_OUT_STDERR =
  /authentication required|run 'cursor-agent login'|api key is invalid/i;
