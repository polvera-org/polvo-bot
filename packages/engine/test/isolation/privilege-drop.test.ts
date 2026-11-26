// The privilege drop, for real (design 3.1, 7.4): a child started through the kernel's one setpriv
// line (`dropPrivileges`, via `probeChildCaps` and `execCapture`) as a pool uid holds nothing and
// cannot get anything back. The local launcher passes its conformance suite as a pool uid. And the
// process that starts runs holds what the entrypoint gave the API, nothing more. Inside the
// workspace container only (support.ts).
import { readFile, readdir } from "node:fs/promises";

import { createLocalLauncher, execCapture, runIdentity } from "@polvo/kernel/harness";
import { dropPrivileges, launcherConformance, probeChildCaps, registerConformance } from "@polvo/kernel/testing";
import { describe, expect, it } from "vitest";

import { A, B, IN_CONTAINER, SWEPT, as } from "./support.js";

const CAP_FIELDS = ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"] as const;
/** CAP_NET_ADMIN's bit (linux/capability.h). */
const CAP_NET_ADMIN = 12n;

/** `Name:\tvalue` lines of a /proc status file. */
function statusFields(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return out;
}

/** The pid of the running API (`node .../apps/api/dist/main.js`), the process that starts runs. */
async function apiPid(): Promise<number> {
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const cmd = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
    if (cmd.split("\0").some((a) => a.endsWith("apps/api/dist/main.js"))) return Number(name);
  }
  throw new Error("the API is not running in this container");
}

describe.skipIf(!IN_CONTAINER)("isolation: the local launcher as a pool uid", () => {
  registerConformance(launcherConformance(() => createLocalLauncher(), { as: runIdentity(SWEPT) }), it);
});

describe.skipIf(!IN_CONTAINER)("isolation: the privilege drop", () => {
  it("gives a pool uid's child all five capability sets zero", async () => {
    const caps = await probeChildCaps(A);
    for (const f of CAP_FIELDS) expect(caps[f], f).toMatch(/^0{16}$/);
  });

  it("gives the child the pool uid and gid only, no supplementary group, and no-new-privs", async () => {
    const r = await as(A, "/bin/cat", ["/proc/self/status"]);
    expect(r.error).toBeNull();
    const s = statusFields(r.stdout);
    expect(s.Uid).toBe(`${A.uid}\t${A.uid}\t${A.uid}\t${A.uid}`);
    expect(s.Gid).toBe(`${A.gid}\t${A.gid}\t${A.gid}\t${A.gid}`);
    expect(s.Groups).toBe("");
    expect(s.NoNewPrivs).toBe("1");
    // The container's seccomp profile reaches every child (mode 2: filter).
    expect(s.Seccomp).toBe("2");
  });

  it("does not let the child become root, the service user or another space's uid", async () => {
    for (const target of ["0", "polvo", String(B.uid)]) {
      const r = await as(A, "/usr/bin/setpriv", [`--reuid=${target}`, "--", "/bin/true"]);
      expect(r.ok, `setpriv --reuid=${target}`).toBe(false);
      expect(r.stderr).toMatch(/Operation not permitted/);
    }
  });

  it("gives a setuid-root binary nothing (no-new-privs)", async () => {
    // mount is setuid root in the image; under no-new-privs it runs as the pool uid.
    const r = await as(A, "/usr/bin/mount", ["-t", "tmpfs", "none", "/mnt"]);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/must be superuser/);
  });

  it("refuses the child a user namespace, by unshare, by clone, and from a grandchild (review M1)", async () => {
    // Inside one, the child would hold CAP_NET_ADMIN over nf_tables. The drop's NO_USERNS filter.
    const direct = await as(A, "/usr/bin/unshare", ["--user", "--map-root-user", "--net", "/usr/sbin/nft", "add", "table", "ip", "t"]);
    expect(direct.ok).toBe(false);
    expect(direct.stderr).toMatch(/unshare failed: Operation not permitted/);
    const nested = await as(A, "/bin/sh", ["-c", "/usr/bin/unshare -rn /bin/true"]);
    expect(nested.ok).toBe(false);
    expect(nested.stderr).toMatch(/unshare failed: Operation not permitted/);
    // clone(CLONE_NEWUSER | SIGCHLD), the raw syscall: -1 EPERM, no child.
    const clone = await as(A, "/usr/bin/python3", [
      "-c",
      "import ctypes,os,platform;n={'x86_64':56,'aarch64':220}[platform.machine()];r=ctypes.CDLL(None,use_errno=True).syscall(n,0x10000011,0,0,0,0);r==0 and os._exit(0);print(r,ctypes.get_errno())",
    ]);
    expect(clone.stdout.trim()).toBe("-1 1");
  });

  it("lets the sandbox launcher's drop make a user and a network namespace, and refuses every other kind (seccomp profile)", async () => {
    // Sandbox steps need the first two (engine sandbox/netns.ts); the profile allows nothing more.
    const asLauncher = (args: string[]) => {
      const cmd = dropPrivileges("/usr/bin/unshare", args, A, undefined, { allowUserNamespace: true });
      return execCapture(cmd.bin, cmd.args, { env: { PATH: "/usr/bin:/bin" }, cwd: "/", timeoutMs: 15_000 });
    };
    const ok = await asLauncher(["--user", "--map-root-user", "--net", "/bin/true"]);
    expect(ok.ok, ok.stderr).toBe(true);
    for (const kind of ["--mount", "--pid", "--ipc", "--uts", "--cgroup", "--time"]) {
      const r = await asLauncher(["--user", "--map-root-user", kind, "--fork", "/bin/true"]);
      expect(r.ok, kind).toBe(false);
      expect(r.stderr, kind).toMatch(/Operation not permitted/);
    }
  });

  it("refuses the child an AF_ALG socket, and still gives it AF_UNIX (seccomp profile)", async () => {
    // AF_ALG (38) is the kernel crypto API; Docker's default refuses it from moby/profiles v0.2.4
    // (deploy/workspace/README.md). It needs no capability, so EPERM here is the profile.
    const open = (family: string) =>
      as(A, "/usr/bin/python3", [
        "-c",
        `import socket; socket.socket(${family}, socket.SOCK_SEQPACKET)`,
      ]);
    const unix = await open("socket.AF_UNIX");
    expect(unix.ok, unix.stderr).toBe(true);
    const alg = await open("socket.AF_ALG");
    expect(alg.ok).toBe(false);
    expect(alg.stderr).toMatch(/Operation not permitted/);
  });

  it("runs this suite with exactly the API's capabilities, and NET_ADMIN is in no set", async () => {
    const mine = statusFields(await readFile("/proc/self/status", "utf8"));
    const api = statusFields(await readFile(`/proc/${await apiPid()}/status`, "utf8"));
    for (const f of CAP_FIELDS) {
      expect(mine[f], `this process ${f}`).toBe(api[f]);
      expect((BigInt(`0x${api[f]}`) >> CAP_NET_ADMIN) & 1n, `the API's ${f} holds NET_ADMIN`).toBe(
        0n,
      );
    }
    // The ambient set is what reaches the API's children before the drop: it must not be empty,
    // or nothing above proved the drop removes anything.
    expect(api.CapAmb).not.toMatch(/^0+$/);
    expect(api.NoNewPrivs).toBe("1");
  });
});
