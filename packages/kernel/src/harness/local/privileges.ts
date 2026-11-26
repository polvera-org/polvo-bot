// The privilege drop of the local launcher: the setpriv, prlimit and choom command lines every
// process of a run user is started under. Stateless: each function returns a command line.
// Moved from proc.ts; the one addition is `pythonBin`, for a launcher built with stand-in bins.
import type { ProcessLimits, RunAs } from "../../points/harness.js";

export const SETPRIV_BIN = "/usr/bin/setpriv";
/** util-linux, next to setpriv (workspace container design 4.1). */
export const PRLIMIT_BIN = "/usr/bin/prlimit";
/** util-linux too. Sets the child's `oom_score_adj` (agent's computer design 3.5, G3). */
export const CHOOM_BIN = "/usr/bin/choom";
/**
 * The OOM score of every run child: the container shares one memory limit with the API, so under
 * pressure the kernel kills a run's process first. A run user may raise it, never lower it (spike 3).
 */
export const RUN_OOM_SCORE = 800;

/** Debian's python3: the image has it (Dockerfile `base`), the homelab install adds it. */
export const PYTHON_BIN = "/usr/bin/python3";
/**
 * `python3 NO_USERNS bin args` runs `bin args` unable to create a user namespace: it sets
 * no-new-privs, adds a seccomp filter that answers EPERM to `unshare` and `clone` with
 * CLONE_NEWUSER (clone3 is ENOSYS under the container's profile already), then execs. Native and
 * compat syscall numbers of x86_64 (x32 too), i386, aarch64 and arm; any other architecture is
 * killed. The filter is inherited by every descendant and cannot be removed. `-I -S`: no
 * environment, user site or current folder reaches the interpreter. One line, fixed text. Exits
 * 125 when the filter cannot be set, 127 when `bin` cannot be started (as setpriv does).
 */
export const NO_USERNS = [
  "-I",
  "-S",
  "-c",
  [
    "import ctypes,os,struct,sys",
    // Per architecture, six instructions: arch, nr (x32 bit masked), unshare or clone -> check.
    "A=((0xc000003e,272,56,0xbfffffff),(0x40000003,310,120,0xffffffff),(0xc00000b7,97,220,0xffffffff),(0x40000028,337,120,0xffffffff))",
    "P=[x for k,(a,u,c,m) in enumerate(A) for x in ((32,0,0,4),(21,0,4,a),(32,0,0,0),(84,0,0,m),(21,20-6*k,0,u),(21,19-6*k,21-6*k,c))]",
    // 24 kill (unknown arch); 25 load flags; 26 CLONE_NEWUSER set -> 28 EPERM, else 27 allow.
    "P+=[(6,0,0,0x80000000),(32,0,0,16),(69,1,0,0x10000000),(6,0,0,0x7fff0000),(6,0,0,0x50001)]",
    "b=b''.join(struct.pack('HBBI',*p) for p in P)",
    "F=type('F',(ctypes.Structure,),{'_fields_':[('n',ctypes.c_ushort),('f',ctypes.c_char_p)]})",
    "c=ctypes.CDLL(None,use_errno=True)",
    "e=c.prctl(38,1,0,0,0) or c.prctl(22,2,ctypes.byref(F(len(P),b)),0,0)",
    "e and (sys.stderr.write('polvo: could not refuse user namespaces: '+os.strerror(ctypes.get_errno())+'\\n'),os._exit(125))",
    "sys.excepthook=lambda t,v,tb:(sys.stderr.write('polvo: could not start '+sys.argv[1]+': '+str(v)+'\\n'),os._exit(127))",
    "os.execvp(sys.argv[1],sys.argv[1:])",
  ].join(";"),
] as const;

/**
 * The one setpriv command line for running `bin args` as `runAs`. Every child that runs as a run
 * user goes through here: the local launcher's `spawn`, `exec` and `sweep` (harness runs, git and
 * file helpers, checks, sandbox slots, sweeps) and the callers not moved to it yet (the sign-in,
 * the isolation probes). `null` runs `bin args` as the current user (development, `POLVO_ISOLATION=none`). Linux only.
 *
 * The flags, and why:
 * - `--inh-caps=-all --ambient-caps=-all --bounding-set=-all`: mandatory. Node's
 *   `spawn({ uid, gid })` from a parent holding ambient capabilities (the unit's SETUID, SETGID,
 *   SETPCAP, KILL, CHOWN) leaves them in the child; without these three flags the child keeps all
 *   five (spike S1, item 3).
 * - `--clear-groups`, not `--init-groups`: the run user reaches every shared folder through its
 *   primary gid, which `--regid` sets (pool users are created with a group of their own number and
 *   no other membership; space folders are `polvo:<space gid>` 2750/2770). Supplementary groups
 *   would only add access nobody planned, and `--init-groups` also fails for a uid without a
 *   passwd entry. Clearing needs no NSS lookup and gives a child exactly one group.
 * - `--no-new-privs`: no run user legitimately runs a setuid or file-capability binary. The
 *   homelab unit (`NoNewPrivileges=yes`) and the container (`no-new-privileges`) already set it on
 *   the parent, so there it changes nothing; here it holds for any parent that forgot. *
 * Then `NO_USERNS`: the child may not create a user namespace (review M1). The container's seccomp
 * profile allows one to every uid, because sandbox steps need it (engine sandbox/netns.ts), and
 * inside one a process holds CAP_NET_ADMIN over the kernel's nf_tables and netlink code. Only the
 * sandbox launcher passes `allowUserNamespace`; it refuses its command the same way, inside.
 */
export function dropPrivileges(
  bin: string,
  args: string[],
  runAs: RunAs | null | undefined,
  setprivBin: string = SETPRIV_BIN,
  o: { allowUserNamespace?: boolean; pythonBin?: string } = {},
): { bin: string; args: string[] } {
  if (!runAs) return { bin, args };
  if (!o.allowUserNamespace) [bin, args] = [o.pythonBin ?? PYTHON_BIN, [...NO_USERNS, bin, ...args]];
  return {
    bin: setprivBin,
    args: [
      `--reuid=${runAs.uid}`,
      `--regid=${runAs.gid}`,
      "--clear-groups",
      "--inh-caps=-all",
      "--ambient-caps=-all",
      "--bounding-set=-all",
      "--no-new-privs",
      "--",
      bin,
      ...args,
    ],
  };
}

/**
 * `bin args` under `limits` (W12): `prlimit` sets them on itself, soft and hard, then execs the
 * command, so every process the child starts inherits them. Put inside the privilege drop
 * (`dropPrivileges(prlimit ...)`), as the sandbox slots do, so the run user can only lower them.
 */
export function withProcessLimits(
  bin: string,
  args: string[],
  limits: ProcessLimits | null | undefined,
  prlimitBin: string = PRLIMIT_BIN,
): { bin: string; args: string[] } {
  if (!limits) return { bin, args };
  return {
    bin: prlimitBin,
    args: [
      `--nproc=${limits.processes}`,
      `--data=${limits.dataBytes}`,
      `--fsize=${limits.fileBytes}`,
      `--nofile=${limits.openFiles}`,
      "--",
      bin,
      ...args,
    ],
  };
}

/**
 * `bin args` with `oom_score_adj` at `score`, through `choom`, which every process the child starts
 * inherits. Goes innermost: `setpriv … -- prlimit … -- choom -n 800 -- bin`, so it runs as the run
 * user and adds no step on the root side (spike 3).
 */
export function withOomScore(
  bin: string,
  args: string[],
  score: number | null | undefined,
  choomBin: string = CHOOM_BIN,
): { bin: string; args: string[] } {
  if (score === null || score === undefined) return { bin, args };
  if (!Number.isInteger(score) || score < -1000 || score > 1000)
    throw new Error(`oom score must be an integer from -1000 to 1000, got ${score}`);
  return { bin: choomBin, args: ["-n", String(score), "--", bin, ...args] };
}

/** The util-linux and python binaries the local launcher wraps a run user's command in. */
export interface LocalBins {
  setpriv: string;
  prlimit: string;
  choom: string;
  python: string;
}

export const LOCAL_BINS: LocalBins = {
  setpriv: SETPRIV_BIN,
  prlimit: PRLIMIT_BIN,
  choom: CHOOM_BIN,
  python: PYTHON_BIN,
};
