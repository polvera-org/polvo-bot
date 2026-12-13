// The crabagent build pinned for the workspace container's one-click install (#291, #296): the
// static musl archives Sandcrab publishes with each release, which run on any Linux (Polvo's
// container is Debian bookworm, glibc 2.36; Sandcrab's glibc builds need 2.39).
//
// Where the values came from: polvera-org/sandcrab release v0.4.1, published 2026-12-13. Both
// archives were downloaded on 2026-12-13 and hashed here; each digest equals the release's
// `SHA256SUMS` and GitHub's asset digest. Neither file is read at install time: the pin is checked
// against what this file records, once, when the build was pinned.
//
// 0.4.0 renamed the agent to `sandcrab-agent`; 0.4.x still publishes the `crabagent-*` archives,
// and their binary is the same program under its old name (`--version` says `crabagent <version>`,
// the `CRABAGENT_*` variables still work). Each archive holds
// `crabagent-<version>-<triple>/{crabagent,LICENSE}`. The binary's own SHA-256 is recorded too,
// checked after unpacking. Neither binary was run when 0.4.1 was pinned: x64 is static-pie,
// arm64 static, both checked by digest only.

export interface CrabagentPin {
  version: string;
  /** SHA-256 of `crabagent-<version>-<x86_64|aarch64>-unknown-linux-musl.tar.gz`. */
  sha256: { arm64: string; x64: string };
  /** SHA-256 of the `crabagent` binary inside: checked after unpacking. */
  binarySha256: { arm64: string; x64: string };
}

export const CRABAGENT_CLI_PIN: CrabagentPin = {
  version: "0.4.1",
  sha256: {
    arm64: "532e05210197454d58c74110319005fbc43ca41fea8e9c5daee73da00d60230d",
    x64: "9e3259609c518569d732d56e29696cda572fd5a4190b606c444f1fa9c42c390d",
  },
  binarySha256: {
    arm64: "95908cda02235957daf6bcba53c1d31a882189784558cde8dee31a6f2f0a8f67",
    x64: "1d8dc9fd38f3aaa6f2412c9d54497d1146541415dc33ee7b2e10ca48a0a5b429",
  },
};
