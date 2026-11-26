// The Claude Code CLI this plugin is checked against, pinned for the workspace container's
// one-click install (design amendment 1; spike S6). The host downloads exactly this version from
// Anthropic, checks the release manifest's signature against the key below, then the binary's
// SHA-256 against the manifest. Raise the version here, and only here, after checking the plugin
// against the new CLI (README.md, "Checked against").

import { CLAUDE_ACP_LOCKFILE, CLAUDE_ACP_MANIFEST } from "./acp-lock.js";

export const CLAUDE_CLI_PIN = {
  // One CLI for both transports: the `cli` transport runs it, the `acp` transport's adapter drives
  // it (`CLAUDE_CODE_EXECUTABLE`). 2.1.332: the newest release (2026-11-26), and the adapter needs
  // ≥ 2.1.323 (`mcpServersDelivery: "initialize"`). The `cli` checks were re-run on it on
  // 2026-11-26 (README.md, "Checked against"); its manifest was checked with gpgv against the key
  // below on 2026-11-25.
  version: "2.1.332",
  /**
   * The release signing key's fingerprint, as printed in Anthropic's setup docs. A manifest counts
   * as signed only when gpgv reports a valid signature by this primary key.
   */
  fingerprint: "31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE",
  /** https://downloads.claude.ai/keys/claude-code.asc, fetched 2026-11-19; fingerprint checked. */
  publicKey: `-----BEGIN PGP PUBLIC KEY BLOCK-----

mQINBGnK73ABEACnbytJXkjweYrwIr0aLEFRlH+C0nF44KxFc7gQmJ6PjSPMGZAD
dxZcaixU7zZl8WxEpVO0wLmIH8cf2zGOdyuZg1Yaugk1vHb2b8WBhAGCQJdPgB8W
XquedepEYtk56uP/gCoTjJDUZluEGBHnlnuujSJ4orxEdhSykEoAUfJZGEILPpMd
bphFt/Sn+Eb/TxM5jpKPdwnv8AShNF/1mZU1fWTQq9tRKJUakZj04gdaDFElQXak
CtTij+GT6yoYCARSHwGO+PC/Pr6q4tc+D7LRjxSBvUWDoFSmlqb/PJ1hj9D/7I2O
e4XXniAPWMR56KvxHlzOzrNQdJujbJdSkCwh1ZijkSd3y8ayW5WYUTGdRab99NUw
agzlabe/VVF6kzJ0Scn5q3PihB2Y9Bwo0CKnkYk7a7KT77EWv0Kkq+VHmOtqX3a2
hhX+b6a6ve9rzJ1qZYGj+obv/C3Sx1LzUjAfqVy7RJDf2uAoP5t2g8u/TkSpUxhM
VEjZBkSxYZhMyzQM6t8IgkUfnSrIPTHixbDWARZ4beMOBjxyPZK1nP7OOrNR3TkK
JtwLMQAabURCDnL0PjS0iwBTU4jtumBD1XSULyWuoTvMljrpQr1nV1oDyOt0OLqa
KA2McWtd9PdXhC8y2EIg7TmrTlJLfHYbdmkiCYj4J49Q8HWkN/6WE+RTUwARAQAB
tD5BbnRocm9waWMgQ2xhdWRlIENvZGUgUmVsZWFzZSBTaWduaW5nIDxzZWN1cml0
eUBhbnRocm9waWMuY29tPokCUQQTAQoAOxYhBDHd3iTd+rZ59C170rqpKf8afsrO
BQJpyu9wAhsPBQsJCAcCAiICBhUKCQgLAgQWAgMBAh4HAheAAAoJELqpKf8afsrO
l5IP/2I8X1dFy5xYczWB/coIxGjuzS/V6ByZGZZEJsbr04pmuHiFUykJqPGWGQ6q
U0YF5iEwvEkaagS5m7DzhSEf3FM3Cgafax/6d70tar9Vr1D+w6uPfxetu7u/WYJp
aolIsdh5fTrBh9zSM1Njl8FM8wG8CwZQjS33Oa7d8cwRkgdUWbt6LXgz+cTQNuBn
BgW6Ks7oZFI25dfu0ojDR+aDFJg4+4wZoyDLPvJz1SIrJ5WFGs67zsx9SfS3yZnf
XKmBe+f0dUy+GJ2nFZrXFf99+c0dPEHYO8DCeAHZizjkFrdYtUHdDU0YDYEGkLJa
bE+pgcpkHf5EvsZzHsyDbl95W/eh7pcXMbwkN+W4CBYUE9X4uHhqzWaC5yAVRWUA
1BJ9V4LjZfHPLEJt0I3TxzXiEg9/BVeaTYq9RjaxIFo9Nfk158HqJY6SA5jslBlx
Gv/No8u+xVcze2UJyGVfEIUfm92+0UAIkny3+5cuVV0ICzJxXlXj0CnLM9Lt50wE
p3suVwuBEviCbZ08eAH1Ht8gbBdSsiOkIU8CX3v/scwHHx5q0+NBL6xLrQObg13a
tRXBlKObfElkPN3lTUbUnJOW4U8uSjH8VRP+AujKWMDFe7x0zCs+iYY1mTOvbrTS
9n3CmZUmbynZ+E/QWNENpW/pDNZdWFy43PASmML5FHu4m9Sn
=oqMI
-----END PGP PUBLIC KEY BLOCK-----
`,
} as const;

/**
 * The oldest CLI the `acp` transport's adapter runs on: 0.112.0 sends its MCP servers with
 * `mcpServersDelivery: "initialize"`, which CLIs before 2.1.323 fail with (spike 2). A server whose
 * installed CLI is older (one installed before the pin moved) gets a plain message on `acp`.
 */
export const CLAUDE_ACP_MIN_CLI = "2.1.323";

/** Whether `version` (`x.y.z`) is older than {@link CLAUDE_ACP_MIN_CLI}; false when unreadable. */
export function belowAcpMinCli(version: string | undefined): boolean {
  const parse = (v: string | undefined) => /^(\d+)\.(\d+)\.(\d+)/.exec(v ?? "")?.slice(1).map(Number);
  const v = parse(version);
  const min = parse(CLAUDE_ACP_MIN_CLI)!;
  if (!v) return false;
  for (let i = 0; i < 3; i += 1) if (v[i] !== min[i]) return v[i]! < min[i]!;
  return false;
}

/** What `acp` says on a CLI below {@link CLAUDE_ACP_MIN_CLI}. */
export const acpCliTooOld = (version: string): string =>
  `Claude Code ${version} is too old for ACP. Update it on this page to ${CLAUDE_CLI_PIN.version}.`;

/**
 * The ACP adapter for the `acp` transport (design §6.2): an npm recipe (`npmRecipe` in
 * @polvo/engine takes this as its `NpmPin`), installed beside the CLI and owned by this plugin.
 * Launched as `node <entry>` with `CLAUDE_CODE_EXECUTABLE` set to the pinned CLI above.
 */
export const CLAUDE_ACP_PIN = {
  id: "claude-acp",
  plugin: "claude",
  name: "Claude Code ACP adapter",
  package: "@agentclientprotocol/claude-agent-acp",
  version: "0.112.0",
  entry: "dist/index.js",
  // The adapter and its SDK without the SDK's bundled CLI (an optional package, ~380 MB): polvo
  // names its own CLI (`CLAUDE_CODE_EXECUTABLE`). Spike 3 (O-9): 78 MB, a full session ran.
  sizeMb: 80,
  omitOptional: true,
  manifest: CLAUDE_ACP_MANIFEST,
  lockfile: CLAUDE_ACP_LOCKFILE,
} as const;
