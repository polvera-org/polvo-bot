// The crabagent build pinned for the workspace container's one-click install (#291, #296): the
// static musl archives Sandcrab publishes with each release, which run on any Linux (Polvo's
// container is Debian bookworm, glibc 2.36; Sandcrab's glibc builds need 2.39).
//
// Where the values came from: polvera-org/sandcrab release v0.3.0, published 2026-12-07. Both
// archives were downloaded on 2026-12-07 and hashed here; each digest equals the release's own
// `<archive>.sha256`, its `SHA256SUMS` and GitHub's asset digest. Neither file is read at install
// time: the pin is checked against what this file records, once, when the build was pinned.
//
// Each archive holds `crabagent-<version>-<triple>/{crabagent,LICENSE}`. The binary's own SHA-256
// is recorded too, checked after unpacking. x64 was run on 2026-12-07: static-pie, `crabagent
// --version` prints `crabagent 0.3.0`, and `crabagent acp --host-sandbox` answered an ACP
// `initialize`. arm64 is checked by digest only (no arm64 machine to run it on).

export interface CrabagentPin {
  version: string;
  /** SHA-256 of `crabagent-<version>-<x86_64|aarch64>-unknown-linux-musl.tar.gz`. */
  sha256: { arm64: string; x64: string };
  /** SHA-256 of the `crabagent` binary inside: checked after unpacking. */
  binarySha256: { arm64: string; x64: string };
}

export const CRABAGENT_CLI_PIN: CrabagentPin = {
  version: "0.3.0",
  sha256: {
    arm64: "3113b956b5488e7f79999afc7b32dd187718b271f9a401b6235c1e5bfd4b1696",
    x64: "260fdea1d2aff58749323c6d59f8c28ca2b94c542468b06d9ddbf5ef521bd92f",
  },
  binarySha256: {
    arm64: "2d10cb28283d5a7b153891ae1631f831faca253fd7336fba1622c1989a2fc4db",
    x64: "7dbb10b3d7631a704a74881ab3a375c746e02e09703983506ddd75e8ce54c91e",
  },
};
