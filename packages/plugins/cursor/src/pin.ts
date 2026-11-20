// The Cursor CLI build pinned for the workspace container's one-click install (design amendment
// 1; spike S6). Cursor signs nothing, so the SHA-256 of each platform's tarball is recorded here,
// once, when the build is pinned, and every install is checked against it: a later change on
// Cursor's CDN is caught, a compromise before the pin is not (trust on first use).
//
// The build id is `<date>-<commit>`; both halves are part of the download URL and of what
// `cursor-agent --version` prints. A new build changes the binary, so "Continue chats" and
// "Polvo's tools" switch off until their checks pass again (`binIdentity`, src/cli.ts).

export const CURSOR_CLI_PIN = {
  build: "2026.11.17-f532c45",
  sha256: {
    // Hashed after a download (spike S6) and equal to Cursor's own .sha256 file on 2026-11-19.
    arm64: "dff929e5e5ace2ced880290095df5938545267d73fd1d84be669be75dbdc1558",
    // Cursor's .sha256 file on 2026-11-18 and 2026-11-19. A download of ours matched it: the
    // install on Linux amd64 checked against this pin succeeded (dev-harness review m6, 2026-11-19).
    x64: "189ed41d8963cd22dcdafbbd62f072cc55ac08374c922dbd04aee525f4018ab6",
  },
} as const;
