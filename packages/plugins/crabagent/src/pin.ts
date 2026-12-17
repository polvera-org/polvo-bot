// The crab build pinned for the workspace container's one-click install (#291, #296, #766): the
// static musl archives Sandcrab publishes with each release. They run on any Linux (Polvo's
// container is Debian bookworm, glibc 2.36; Sandcrab's glibc builds need 2.39).
//
// Source: polvera-org/sandcrab release v0.5.1, published 2026-12-17 UTC. Both archives were
// downloaded on 2026-12-17 and hashed here. Each digest equals the release's `SHA256SUMS`, the
// asset's `.sha256` file and GitHub's asset digest. The install does not read these files: it
// checks the download against this pin.
//
// 0.5.0 renamed the agent to `crab` and removed the `crabagent-*` archives and the `CRABAGENT_*`
// variables. Each archive holds `crab-<version>-<triple>/{crab,sandcrab-agent,LICENSE}`, where
// `sandcrab-agent` is a link to `crab` (kept through 0.5.x only). The install takes `crab` alone.
// The binary's own SHA-256 is recorded too, and checked after unpacking. Neither Linux binary was
// run when 0.5.1 was pinned: both are checked by digest only. The same release's macOS arm64
// build prints `crab 0.5.1` for `crab --version`. 0.5.1 keeps 0.5.0's archive names and layout.
//
// To move to a new release, change this one constant: version and the four digests.

export interface CrabagentPin {
  version: string;
  /** SHA-256 of `crab-<version>-<x86_64|aarch64>-unknown-linux-musl.tar.gz`. */
  sha256: { arm64: string; x64: string };
  /** SHA-256 of the `crab` binary inside: checked after unpacking. */
  binarySha256: { arm64: string; x64: string };
}

export const CRABAGENT_CLI_PIN: CrabagentPin = {
  version: "0.5.1",
  sha256: {
    arm64: "bd26fd409207714d311dd83d0bd9b72b40251329c2eee3e19aa07cf176fc117a",
    x64: "bc6836937fe1c31bcecaa4f4ee2070562988d04cf106817f6f97a9012616b128",
  },
  binarySha256: {
    arm64: "4ad5bdb32909e0a1bdbb4ef22564a0121895b80d873f44913679f579e88ba9e3",
    x64: "d91fd0e31d05652322683c77f535887f0a65f83bcc47f1242a5878cb22c91bd3",
  },
};
