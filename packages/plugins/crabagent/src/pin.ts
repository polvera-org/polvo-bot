// The crabagent build pinned for the workspace container's one-click install (#291, #296): the
// static musl archives Sandcrab publishes with each release, which run on any Linux (Polvo's
// container is Debian bookworm, glibc 2.36; Sandcrab's glibc builds need 2.39).
//
// Where the values came from: polvera-org/sandcrab release v0.4.2, published 2026-12-14 UTC (the
// first with sandcrab#135, ACP compaction). Both archives were downloaded on 2026-12-13 (-03:00)
// and hashed here; each digest equals the release's `SHA256SUMS` and GitHub's asset digest.
// Neither file is read at install time: the pin is checked against what this file records, once,
// when the build was pinned.
//
// 0.4.0 renamed the agent to `sandcrab-agent`; 0.4.x still publishes the `crabagent-*` archives,
// and their binary is the same program under its old name (`--version` says `crabagent <version>`,
// the `CRABAGENT_*` variables still work). Each archive holds
// `crabagent-<version>-<triple>/{crabagent,LICENSE}`. The binary's own SHA-256 is recorded too,
// checked after unpacking. Neither Linux binary was run when 0.4.2 was pinned: x64 is
// static-pie, arm64 static, both checked by digest only. The same release's macOS arm64 build,
// started as `crabagent`, prints `crabagent 0.4.2`.

export interface CrabagentPin {
  version: string;
  /** SHA-256 of `crabagent-<version>-<x86_64|aarch64>-unknown-linux-musl.tar.gz`. */
  sha256: { arm64: string; x64: string };
  /** SHA-256 of the `crabagent` binary inside: checked after unpacking. */
  binarySha256: { arm64: string; x64: string };
}

export const CRABAGENT_CLI_PIN: CrabagentPin = {
  version: "0.4.2",
  sha256: {
    arm64: "3e6ed6d872b66e2ba6c477a04dfa3daacb385c763a4c297528cb36671539bd86",
    x64: "5e74c574960f793fc2defc64e6e2b9e358dfedb3b4eadd92dca805c7a94fd5b2",
  },
  binarySha256: {
    arm64: "82206748bd01fc49aa6eb385ccd2f31853d38c5c472e4278a3e2de89373351b1",
    x64: "2394afe363c3aad68a7316ae050b771123a4d0cc172a6f2ac6c831a6830bbc36",
  },
};
