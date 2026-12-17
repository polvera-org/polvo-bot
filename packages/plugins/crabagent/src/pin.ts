// The crab build pinned for the workspace container's one-click install (#291, #296, #766): the
// static musl archives Sandcrab publishes with each release. They run on any Linux (Polvo's
// container is Debian bookworm, glibc 2.36; Sandcrab's glibc builds need 2.39).
//
// Source: polvera-org/sandcrab release v0.5.0, published 2026-12-17 UTC. Both archives were
// downloaded on 2026-12-17 and hashed here. Each digest equals the release's `SHA256SUMS`, the
// asset's `.sha256` file and GitHub's asset digest. The install does not read these files: it
// checks the download against this pin.
//
// 0.5.0 renamed the agent to `crab` and removed the `crabagent-*` archives and the `CRABAGENT_*`
// variables. Each archive holds `crab-<version>-<triple>/{crab,sandcrab-agent,LICENSE}`, where
// `sandcrab-agent` is a link to `crab` (kept through 0.5.x only). The install takes `crab` alone.
// The binary's own SHA-256 is recorded too, and checked after unpacking. Neither Linux binary was
// run when 0.5.0 was pinned: both are checked by digest only. The same release's macOS arm64
// build prints `crab 0.5.0` for `crab --version`.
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
  version: "0.5.0",
  sha256: {
    arm64: "6f3e2e32ea1042769b4721c64ddba5f591e49fb7511408f437dcdb8e3be686ad",
    x64: "88f8d3e2e105c8b0a77d53b73b81dfb6b661fd3feec8b1332ead47515f534130",
  },
  binarySha256: {
    arm64: "249acdb86117c43081173a9d8b75db5594c8795dd05f8b63af1f080dc6315089",
    x64: "f434e87fa320926084b6c2accc24b4b69d2c23b04f58102a8556a02c2d513b97",
  },
};
