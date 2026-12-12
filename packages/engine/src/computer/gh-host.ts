// Runs the real `gh` on the host. `GH_TOKEN` exists only in that child. Its config dir is a
// temporary directory removed before this returns, so the token is not left in a hosts file.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HOST, currentLauncher } from "@polvo/kernel/harness";

export const GH_BIN = "/opt/polvo/agent/libexec/gh";

export async function runGhOnHost(o: {
  args: string[];
  stdin: string;
  token: string;
  cwd: string;
}): Promise<{ code: number; stdout: string; stderr: string }> {
  const dir = await mkdtemp(join(tmpdir(), "polvo-gh-"));
  try {
    const r = await currentLauncher().exec({
      label: "exec:gh",
      argv: [GH_BIN, ...o.args],
      env: {
        // The image's PATH. gh itself is an absolute path; this is what it uses to find git.
        PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        HOME: dir,
        GH_CONFIG_DIR: dir,
        GH_TOKEN: o.token,
        GH_PROMPT_DISABLED: "1",
        LANG: "C.UTF-8",
        GIT_TERMINAL_PROMPT: "0",
      },
      cwd: resolve(o.cwd),
      as: HOST,
      timeoutMs: 60_000,
      killGraceMs: 500,
      maxOutputBytes: 8 * 1024 * 1024,
      ...(o.stdin ? { input: o.stdin } : {}),
    });
    if (r.spawnError || r.unavailable) {
      return { code: 127, stdout: "", stderr: "gh is not available on this host\n" };
    }
    return {
      code: r.code ?? 1,
      stdout: Buffer.from(r.stdout).toString("utf8"),
      stderr: r.stderr,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
