// How a run is signed in. Two ways, chosen by what the host passes:
//
// token  On the homelab. A token from `claude setup-token` (or an Anthropic API key) is stored
//        as the plugin's secret and put in the child env as CLAUDE_CODE_OAUTH_TOKEN (or
//        ANTHROPIC_API_KEY). HOME stays the space's harness HOME. Verified on 2.1.322: with an
//        empty HOME and the variable set, `claude auth status` reports `oauth_token`.
// login  In development (POLVO_ISOLATION=none). The current user's own Claude Code login: on
//        macOS it lives in the login keychain and ~/.claude.json, so the child needs the user's
//        real HOME and USER. Verified on 2.1.322: with an env built from nothing plus HOME and
//        USER the CLI is signed in; without USER, or with another HOME, it is not. Nothing else
//        of the user's environment is passed.
export const TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
export const API_KEY_ENV = "ANTHROPIC_API_KEY";

export type ClaudeAuth =
  | { kind: "token"; value: string }
  | { kind: "login"; home: string; user: string }
  | { kind: "none" };

export const hasTokenEnv = (env: Record<string, string>): boolean =>
  Boolean(env[TOKEN_ENV] || env[API_KEY_ENV]);

/** The variables `auth` adds to the child env. Only HOME, USER, LOGNAME or one credential. */
export function authEnv(auth: ClaudeAuth): Record<string, string> {
  switch (auth.kind) {
    case "token":
      return auth.value.startsWith("sk-ant-api")
        ? { [API_KEY_ENV]: auth.value }
        : { [TOKEN_ENV]: auth.value };
    case "login":
      return { HOME: auth.home, USER: auth.user, LOGNAME: auth.user };
    case "none":
      return {};
  }
}

export const NOT_SIGNED_IN =
  "Claude Code is not signed in. Run `claude setup-token` and paste the token in the Claude Code plugin settings.";
