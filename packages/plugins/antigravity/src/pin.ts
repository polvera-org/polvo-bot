// The Antigravity CLI (`agy`) build pinned for the workspace container's one-click install
// (design §6.2; spike 3, A5). Google signs nothing we can check, so the SHA-256 of each
// platform's tarball is recorded here, once, when the build is pinned, and every install is
// checked against it (trust on first use, like the Cursor pin).
//
// Where the values came from: agy's install script reads a manifest per platform at
// `ANTIGRAVITY_MANIFESTS/<linux_amd64|linux_arm64>.json`, which gives `{version, url, sha512}`
// for the latest build only. On 2026-11-25 it named 1.5.17, build 4823843970351104; both tarballs
// were downloaded, checked against the manifest's sha512, then hashed (spike 3, A5). The
// manifest is not read at install time: it moves to each new release, and the pin must not.
//
// The tarball holds one file, `antigravity` (checked for x64 on 2026-11-25). Its own SHA-256 is
// recorded too: x64 equals the `agy` the spike ran; `agy --version` prints `1.5.17`.

/** Where agy's install script reads the latest build per platform. How a new pin is found. */
export const ANTIGRAVITY_MANIFESTS =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

export interface AntigravityPin {
  version: string;
  /** The opaque build id in the download path (`<version>-<build>`). */
  build: string;
  /** SHA-256 of `cli_linux_<arch>.tar.gz`. */
  sha256: { arm64: string; x64: string };
  /** SHA-256 of the `antigravity` binary inside: checked after unpacking. */
  binarySha256: { arm64: string; x64: string };
}

export const ANTIGRAVITY_CLI_PIN: AntigravityPin = {
  version: "1.5.17",
  build: "4823843970351104",
  sha256: {
    arm64: "d6d2b88493e6e02854da478b215cd1dd98fd8cf985b6be37829dacadea4ffc07",
    x64: "6304b4f592ae97e59231cfb1b365ee29c155750c9a881f0cc8efe5f5281077cf",
  },
  binarySha256: {
    arm64: "ea65d564db41f7f16b6efc423ab9abe7b0778c1da0157167b5284b5563131b47",
    x64: "f3f384bd2c15a74a036ebc3b0a2f48695cc6e56523ba0f9524fb6e4c4adb3baa",
  },
};
