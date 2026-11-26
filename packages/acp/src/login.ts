// The shape of the engine's file sign-in recipe (`FileLoginRecipe`, packages/engine/src/harness-login),
// declared here because a plugin never imports the engine; `apps/api` hands the plugins' recipes
// to the engine as they are. The engine runs the CLI's own login command as its sign-in uid with
// the recipe's env, shows the owner the link (and the one-time code, when the CLI prints one),
// types a pasted code back only when the recipe has `checkCode`, and is done when `file` is in the
// sign-in HOME; it then moves it to `<stateDir>/<store>` for runs to link. It never reads the file.
import { delimiter } from "node:path";

/** What a recipe's reader made of the CLI's output so far. */
export interface AcpLoginView {
  /** The checked sign-in link; `state` is what a pasted code must carry ("" when none is pasted). */
  link: { url: string; state: string } | null;
  /** The CLI waits for a pasted code. */
  awaitingCode: boolean;
  /** Always null: a file sign-in prints no token. */
  token: null;
  /** The one-time code the owner types on the vendor's page, or null. */
  code: string | null;
  /** A fixed sentence for the owner when the output says it failed. Never the CLI's words. */
  failure: string | null;
}

export interface AcpLoginRecipe {
  kind: "file";
  /** The plugin id. */
  id: string;
  name: string;
  /** What the CLI may reach through the egress proxy while it signs in. */
  hosts: readonly string[];
  /** The login file the CLI writes, relative to the sign-in HOME. */
  file: string;
  /** Where the space keeps it, relative to its harness state folder (`RunRequest.stateDir`). */
  store: string;
  /** Folders of the space's state (relative to it) sign-out empties and removes too (Codex: CODEX_HOME). */
  signOutRemoves?: string[];
  /** `bin`: the plugin's installed artifact (`HarnessInstaller.binPath`); `home`: the sign-in HOME. */
  command(o: { bin: string; home: string; proxyUrl: string | null }): { bin: string; args: string[]; env: Record<string, string> };
  reader(): { push(chunk: string): AcpLoginView };
  checkCode?(raw: string, state: string): { ok: true; code: string } | { ok: false; message: string };
  keystrokes?(code: string): string[];
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

/** Terminal colours and cursor moves removed, line ends as `\n`: what a reader matches against. */
export const plainText = (s: string): string => s.replace(ANSI, "").replace(/\r\n?/g, "\n");

/**
 * A login command's env, built from nothing: a fixed PATH, HOME and TMPDIR the sign-in HOME, no
 * colours, the egress proxy (with this sign-in's grant) when there is one, and `extra`.
 */
export function loginEnv(home: string, proxyUrl: string | null, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: ["/usr/bin", "/bin"].join(delimiter),
    HOME: home,
    TMPDIR: home,
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    ...(proxyUrl ? { HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl, HTTP_PROXY: proxyUrl, http_proxy: proxyUrl } : {}),
    ...extra,
  };
}
