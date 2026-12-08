// The real probes behind the boot self-test. Every child is a launcher `exec` as the uid it probes
// (`runIdentity`): the launcher drops to that user and holds it until the child has ended, and
// this file builds no command line of its own. Tests pass a launcher with a stub setpriv, or
// replace a probe outright.
import { lookup } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { networkInterfaces } from "node:os";

import { errorMessage } from "@polvo/base";
import type { RunAs } from "@polvo/kernel";
import { currentLauncher, runIdentity } from "@polvo/kernel/harness";
import type { Launcher } from "@polvo/kernel/harness";

import { IP, netnsArgv } from "../sandbox/netns.js";

/**
 * How one TCP connection attempt ended. For a UDP probe (`datagramAs`), `connected` means an
 * answer came back: the datagram reached a listener.
 */
export type ConnectOutcome =
  | { kind: "connected" }
  | { kind: "error"; code: string }
  | { kind: "timeout"; ms: number }
  /** The probe itself did not run (setpriv missing, node refused): proves nothing either way. */
  | { kind: "failed"; reason: string };

export interface ProbeListener {
  port: number;
  /** Connections accepted so far. */
  accepted(): number;
  close(): Promise<void>;
}

export interface IsolationProbes {
  /** Capability sets of a child started as `runAs` through the privilege drop. */
  childCaps(runAs: RunAs): Promise<Record<string, string>>;
  /** One connection from a child running as `runAs`. Never rejects. */
  connectAs(runAs: RunAs, host: string, port: number, timeoutMs: number): Promise<ConnectOutcome>;
  /** One connection from this process (the control). Never rejects. */
  connectSelf(host: string, port: number, timeoutMs: number): Promise<ConnectOutcome>;
  /**
   * One UDP datagram (a DNS query) from a child running as `runAs`, then a wait for the answer.
   * `connected`: an answer came back. Never rejects.
   */
  datagramAs(runAs: RunAs, host: string, port: number, timeoutMs: number): Promise<ConnectOutcome>;
  /**
   * A listener on `host`:`port` (default 127.0.0.1) that counts what it accepts. Port 0 takes a
   * free one; `port` on the result is the real one. Rejects when the port is taken.
   */
  listen(port: number, host?: string): Promise<ProbeListener>;
  /** `net.ipv4.ip_local_port_range`. Null when it cannot be read. */
  ephemeralRange(): Promise<[number, number] | null>;
  /** The resolvers a lookup would ask (`/etc/resolv.conf`). Null when it cannot be read. */
  nameservers(): Promise<string[] | null>;
  /**
   * The ports something listens on at exactly `host` (TCP in LISTEN, UDP unconnected), read from
   * /proc/net/tcp, tcp6, udp and udp6. Null when none of those files can be read.
   */
  listenersOn(host: string): Promise<{ tcp: number[]; udp: number[] } | null>;
  /** The IPv4 default gateway (/proc/net/route). Null when there is none or it cannot be read. */
  defaultGateway(): Promise<string | null>;
  /** This process's own /proc/self/status, as `Name: value` pairs. Rejects when it cannot be read. */
  ownStatus(): Promise<Record<string, string>>;
  /**
   * `unshare --user` as `runAs`, through the privilege drop: whether it made a user namespace.
   * The drop's NO_USERNS filter refuses it (review M1); only the sandbox launcher may make one.
   */
  userNamespaceAs(runAs: RunAs, timeoutMs: number): Promise<UserNamespaceOutcome>;
  /**
   * A sandbox step's network, for real: as `runAs`, the sandbox launcher (sandbox/netns.ts) with
   * a relay on `relayPort` to `socket`, running a child that reports its interfaces, a connection
   * to itself on loopback, a connection to each of `targets`, and the first status line of a
   * CONNECT without a token sent through the relay, and whether `unshare --user` works inside.
   * Never rejects.
   */
  sandboxNetworkAs(
    runAs: RunAs,
    o: { relayPort: number; socket: string; targets: [string, number][] },
    timeoutMs: number,
  ): Promise<SandboxNetworkOutcome>;
  /**
   * Whether a child running as `runAs` can open `file` and read one byte of it. What it read is
   * never printed: the child answers `read` or `error <CODE>` only. Never rejects.
   */
  readAs(runAs: RunAs, file: string, timeoutMs: number): Promise<ReadOutcome>;
  /**
   * As `runAs`, the regular files two levels under each root (`<root>/<a>` and `<root>/<a>/<b>`)
   * that the child can open for reading and does not own. `names[root]` adds first-level names
   * to try when the root itself cannot be listed (a 0711 directory). Paths, owners and modes only:
   * no file is read. Rejects when the probe did not run to an answer.
   */
  readableFilesAs(
    runAs: RunAs,
    roots: string[],
    names: Record<string, string[]>,
    timeoutMs: number,
  ): Promise<ReadableFiles>;
  /** Every IPv4 address of this process's network interfaces, loopback included. */
  localAddresses(): Promise<string[]>;
  /** The addresses a host name resolves to, for this process. A literal address is itself. */
  resolveHost(host: string): Promise<string[]>;
}

/** How a read attempt as a run user ended. */
export type ReadOutcome =
  | { kind: "read" }
  | { kind: "error"; code: string }
  /** The probe itself did not run: proves nothing either way. */
  | { kind: "failed"; reason: string };

/** A file a run user could open that it does not own. */
export interface ReadableFile {
  path: string;
  uid: number;
  /** The permission bits, octal. */
  mode: string;
}

export interface ReadableFiles {
  found: ReadableFile[];
  /** More were found than the child reports (it stops at READABLE_LIMIT). */
  truncated: boolean;
}

/** The most readable files the walking child reports. One is enough to fail. */
export const READABLE_LIMIT = 200;

/** One interface of a sandbox step's namespace, as `ip -j address show` reports it there. */
export interface SandboxInterface {
  name: string;
  /** The link flags (`UP`, `LOOPBACK`, `NOARP`...). */
  flags: string[];
  /** The kernel's operational state (`DOWN`, `UP`, `UNKNOWN`...). */
  state: string;
  /** Each address with its prefix length (`127.0.0.1/8`). */
  addresses: string[];
}

/** What a sandbox step saw of its network (`sandboxNetworkAs`). */
export type SandboxNetworkOutcome =
  | {
      kind: "ran";
      /** Every interface of the step's namespace, from `ip -j address show` inside it. */
      interfaces: SandboxInterface[];
      /** A listener on 127.0.0.1 and a connection to it: `connected`, `error <CODE>` or `timeout`. */
      self: string;
      /** Each target as `host:port` and how the connection ended, as `self`. */
      targets: { target: string; outcome: string }[];
      /** The proxy's status line through the relay, or `error <CODE>` / `timeout`. */
      relay: string;
      /** `unshare --user` inside the step: `created`, or `refused <unshare's message>`. */
      userns: string;
    }
  /** The launcher or the child did not run to an answer: proves nothing either way. */
  | { kind: "failed"; reason: string };

/** How `unshare --user --mount /bin/true` as a run user ended. */
export type UserNamespaceOutcome =
  | { kind: "created" }
  | { kind: "refused"; detail: string }
  /** It did not run to an answer (no unshare, a timeout): proves nothing either way. */
  | { kind: "failed"; reason: string };

export interface ProbeOptions {
  /** What starts each child. Default: the process's bound one (`currentLauncher`). */
  launcher?: Launcher;
  /** The node binary the connecting child runs. Default this process's own. */
  nodeBin?: string;
  /** Room for the child's own start on top of the connection's bound. Default 4000 ms. */
  startSlackMs?: number;
}

/**
 * The connecting child: prints one line, `connected`, `error <CODE>` or `timeout`, and exits 0.
 * Arguments come after the script: host, port, bound in ms.
 */
const CONNECT_SCRIPT = [
  "const [h,p,ms]=process.argv.slice(-3);",
  "const s=require('node:net').connect({host:h,port:Number(p)});",
  "const done=(l)=>{process.stdout.write(l+'\\n');process.exit(0);};",
  "setTimeout(()=>done('timeout'),Number(ms));",
  "s.on('connect',()=>done('connected'));",
  "s.on('error',(e)=>done('error '+(e.code||'UNKNOWN')));",
].join("");

/**
 * The datagram child: sends a DNS query for `polvo-selftest-probe.invalid` and prints one line,
 * `connected` (an answer came back), `error <CODE>` or `timeout`, and exits 0. The firewall's
 * reject makes the send itself fail with EPERM (spike S1).
 */
const DATAGRAM_SCRIPT = [
  "const [h,p,ms]=process.argv.slice(-3);",
  "const q=Buffer.from('504f0100000100000000000014706f6c766f2d73656c66746573742d70726f626507696e76616c69640000010001','hex');",
  "const s=require('node:dgram').createSocket(h.includes(':')?'udp6':'udp4');",
  "const done=(l)=>{process.stdout.write(l+'\\n');process.exit(0);};",
  "setTimeout(()=>done('timeout'),Number(ms));",
  "s.on('message',()=>done('connected'));",
  "s.on('error',(e)=>done('error '+(e.code||'UNKNOWN')));",
  "s.send(q,Number(p),h,(e)=>{if(e)done('error '+(e.code||'UNKNOWN'));});",
].join("");

/**
 * The reading child: opens the file named by the last argument, reads one byte into a buffer it
 * drops, and prints `read` or `error <CODE>`. The byte is never written anywhere.
 */
const READ_SCRIPT = [
  "const f=process.argv[process.argv.length-1];const fs=require('node:fs');",
  "try{const d=fs.openSync(f,'r');try{fs.readSync(d,Buffer.alloc(1),0,1,null);}finally{fs.closeSync(d);}",
  "process.stdout.write('read\\n');}catch(e){process.stdout.write('error '+(e.code||'UNKNOWN')+'\\n');}",
].join("");

/**
 * The walking child: the last argument is JSON `{roots, names, limit}`. For each root it lists
 * two levels (adding `names[root]` at the first), skips symlinks and anything not a regular
 * file, and opens each file it does not own read-only and non-blocking, then closes it. Nothing
 * is read. Prints one JSON line `{found, truncated}`.
 */
const WALK_SCRIPT = [
  "const fs=require('node:fs'),p=require('node:path');",
  "const {roots,names,limit}=JSON.parse(process.argv[process.argv.length-1]);",
  "const me=process.getuid();const found=[];let truncated=false;",
  "const ls=(d)=>{try{return fs.readdirSync(d);}catch{return [];}};",
  "const st=(f)=>{try{return fs.lstatSync(f);}catch{return null;}};",
  "const check=(f,s)=>{if(!s.isFile()||s.uid===me)return;",
  "try{fs.closeSync(fs.openSync(f,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK));}catch{return;}",
  "if(found.length>=limit){truncated=true;return;}",
  "found.push({path:f,uid:s.uid,mode:(s.mode&0o7777).toString(8)});};",
  "for(const r of roots){const first=[...new Set([...ls(r),...(names[r]||[])])];",
  "for(const a of first){const fa=p.join(r,a);const sa=st(fa);if(!sa||sa.isSymbolicLink())continue;",
  "if(sa.isDirectory()){for(const b of ls(fa)){const fb=p.join(fa,b);const sb=st(fb);if(sb)check(fb,sb);}}",
  "else check(fa,sa);}}",
  "process.stdout.write(JSON.stringify({found,truncated})+'\\n');",
].join("");

/**
 * The child inside a sandbox step's namespace: the last argument is JSON `{relayPort, targets, ms}`.
 * Prints one JSON line `{interfaces, self, targets, relay}`.
 */
const SANDBOX_NETWORK_SCRIPT = [
  "const net=require('node:net'),cp=require('node:child_process');",
  "const {relayPort,targets,ms}=JSON.parse(process.argv[process.argv.length-1]);",
  "const conn=(h,p)=>new Promise((r)=>{const s=net.connect({host:h,port:p});",
  "const t=setTimeout(()=>{s.destroy();r('timeout');},ms);",
  "s.on('connect',()=>{clearTimeout(t);s.destroy();r('connected');});",
  "s.on('error',(e)=>{clearTimeout(t);r('error '+(e.code||'UNKNOWN'));});});",
  "const relay=()=>new Promise((r)=>{const s=net.connect({host:'127.0.0.1',port:relayPort});let b='';",
  "const t=setTimeout(()=>{s.destroy();r('timeout');},ms);",
  "s.on('connect',()=>s.write('CONNECT example.com:443 HTTP/1.1\\r\\nHost: example.com:443\\r\\n\\r\\n'));",
  "s.on('data',(d)=>{b+=d;const i=b.indexOf('\\r\\n');if(i>=0){clearTimeout(t);s.destroy();r(b.slice(0,Math.min(i,80)));}});",
  "s.on('error',(e)=>{clearTimeout(t);r('error '+(e.code||'UNKNOWN'));});});",
  "(async()=>{",
  "const nested=require('node:child_process').spawnSync('/usr/bin/unshare',['--user','/bin/true'],{encoding:'utf8'});",
  "const userns=nested.status===0?'created':'refused '+String(nested.stderr||nested.error||'').trim().slice(0,120);",
  // Netlink, not /sys (the mount namespace is the container's): the namespace's own links.
  "let interfaces;try{interfaces=JSON.parse(cp.execFileSync('" + IP + "',['-j','address','show'],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:ms}))",
  ".map((i)=>({name:i.ifname,flags:i.flags,state:i.operstate,addresses:Array.isArray(i.addr_info)?i.addr_info.map((a)=>a.local+'/'+a.prefixlen):i.addr_info}));}",
  "catch(e){interfaces='error '+String(e.stderr||e.message).trim().slice(0,120);}",
  "const srv=net.createServer((c)=>c.destroy());await new Promise((r)=>srv.listen(0,'127.0.0.1',r));",
  "const self=await conn('127.0.0.1',srv.address().port);srv.close();",
  "const out=[];for(const [h,p] of targets)out.push({target:h+':'+p,outcome:await conn(h,p)});",
  "process.stdout.write(JSON.stringify({interfaces,self,targets:out,relay:await relay(),userns})+'\\n');process.exit(0);",
  "})();",
].join("");

/**
 * The sandbox network child's outer budget: each timed step gets `timeoutMs` (the interface
 * listing, the self-connect, every target in turn, and the relay), plus `slack` to start.
 */
export function sandboxNetworkBudgetMs(targets: number, timeoutMs: number, slack: number): number {
  return timeoutMs * (targets + 3) + slack;
}

/** The step's interfaces, every field checked: no state or address is assumed (fail closed). */
function parseInterfaces(v: unknown): SandboxInterface[] {
  if (!Array.isArray(v)) throw new Error("the sandbox network probe reported no interface list");
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((e) => typeof e === "string");
  return v.map((i: unknown) => {
    const o = (i ?? {}) as Record<string, unknown>;
    if (typeof o.name !== "string" || !strings(o.flags) || typeof o.state !== "string" || !strings(o.addresses))
      throw new Error(`the sandbox network probe reported an interface it could not read: ${JSON.stringify(i).slice(0, 160)}`);
    return { name: o.name, flags: o.flags, state: o.state, addresses: o.addresses };
  });
}

/** The sandbox network child's JSON line. Throws on anything else. */
export function parseSandboxNetwork(stdout: string): Extract<SandboxNetworkOutcome, { kind: "ran" }> {
  const v = JSON.parse(stdout.trim().split("\n").pop() ?? "") as Record<string, unknown>;
  if (!Array.isArray(v.targets) || typeof v.self !== "string" || typeof v.relay !== "string" || typeof v.userns !== "string")
    throw new Error("the sandbox network probe printed no report");
  if (typeof v.interfaces === "string")
    throw new Error(`the sandbox step could not list its interfaces: ${v.interfaces.slice(0, 160)}`);
  return {
    kind: "ran",
    interfaces: parseInterfaces(v.interfaces),
    self: v.self,
    targets: (v.targets as { target: unknown; outcome: unknown }[]).map((t) => ({
      target: String(t.target),
      outcome: String(t.outcome),
    })),
    relay: v.relay,
    userns: v.userns,
  };
}

export function parseReadLine(stdout: string): ReadOutcome {
  const last = stdout.trim().split("\n").pop()?.trim() ?? "";
  if (last === "read") return { kind: "read" };
  const m = /^error ([A-Z0-9_]+)$/.exec(last);
  if (m) return { kind: "error", code: m[1]! };
  // Never echo the output: a child that printed something else may have printed what it read.
  return { kind: "failed", reason: last ? "unexpected output" : "no output" };
}

/** The walking child's JSON line. Throws on anything else. */
export function parseReadableFiles(stdout: string): ReadableFiles {
  const last = stdout.trim().split("\n").pop() ?? "";
  const v = JSON.parse(last) as Partial<ReadableFiles>;
  if (!Array.isArray(v.found) || typeof v.truncated !== "boolean")
    throw new Error("the walk printed no file list");
  return {
    found: v.found.map((f) => ({ path: String(f.path), uid: Number(f.uid), mode: String(f.mode) })),
    truncated: v.truncated,
  };
}

/**
 * The host and port of a Postgres URL, nothing else: the user, password and database never leave
 * this function, and a parse error says only that it failed. Null for a URL that names no TCP
 * host (a Unix socket in `?host=/…`, or nothing to parse).
 */
export function databaseEndpoint(url: string): { host: string; port: number } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    // ignore: not a URL: no endpoint, and the line says so
    return null;
  }
  const socket = u.searchParams.get("host");
  if (socket?.startsWith("/")) return null;
  const host = (socket ?? u.hostname).replace(/^\[|\]$/g, "");
  if (!host) return null;
  const port = Number(u.port || "5432");
  return Number.isInteger(port) && port > 0 && port < 65536 ? { host, port } : null;
}

export function parseConnectLine(stdout: string, ms: number): ConnectOutcome {
  const last = stdout.trim().split("\n").pop()?.trim() ?? "";
  if (last === "connected") return { kind: "connected" };
  if (last === "timeout") return { kind: "timeout", ms };
  const m = /^error ([A-Z0-9_]+)$/.exec(last);
  if (m) return { kind: "error", code: m[1]! };
  return {
    kind: "failed",
    reason: last ? `unexpected output "${last.slice(0, 80)}"` : "no output",
  };
}

/**
 * The `nameserver` lines of a resolv.conf, at most three (the C library asks no more). None
 * listed means the C library's default, the local host.
 */
export function parseResolvConf(text: string): string[] {
  const found: string[] = [];
  for (const raw of text.split("\n")) {
    const m = /^\s*nameserver\s+(\S+)/.exec(raw);
    if (m) found.push(m[1]!);
  }
  return found.length ? found.slice(0, 3) : ["127.0.0.1"];
}

/** An address as /proc/net/{tcp,udp}[6] writes it (host-order 32-bit words in hex), as text. */
export function procNetAddress(hex: string): string | null {
  const word = (w: string) => [6, 4, 2, 0].map((i) => parseInt(w.slice(i, i + 2), 16));
  if (/^[0-9A-Fa-f]{8}$/.test(hex)) return word(hex).join(".");
  if (!/^[0-9A-Fa-f]{32}$/.test(hex)) return null;
  const bytes = [0, 8, 16, 24].flatMap((i) => word(hex.slice(i, i + 8)));
  // An IPv4-mapped address (::ffff:a.b.c.d) is that IPv4 address.
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 255 && bytes[11] === 255)
    return bytes.slice(12).join(".");
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i]! << 8) | bytes[i + 1]!).toString(16));
  return canonicalAddress(groups.join(":"));
}

/** An address in one spelling: IPv6 as the URL parser writes it (RFC 5952), IPv4-mapped as IPv4. */
export function canonicalAddress(host: string): string {
  if (!host.includes(":")) return host;
  try {
    const h = new URL(`http://[${host}]`).hostname.slice(1, -1);
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (!mapped) return h;
    const [a, b] = [parseInt(mapped[1]!, 16), parseInt(mapped[2]!, 16)];
    return [a >> 8, a & 255, b >> 8, b & 255].join(".");
  } catch {
    // ignore: not an address it can map: shown as written
    return host;
  }
}

/**
 * The listening ports at exactly `host` in one /proc/net table. `tcp`: state 0A (LISTEN). `udp`:
 * state 07 (an unconnected socket, which is what a UDP server is).
 */
export function parseProcNetListeners(text: string, host: string, kind: "tcp" | "udp"): number[] {
  const want = kind === "tcp" ? "0A" : "07";
  const target = canonicalAddress(host);
  const ports: number[] = [];
  for (const raw of text.split("\n").slice(1)) {
    const f = raw.trim().split(/\s+/);
    const [addr, port] = (f[1] ?? "").split(":");
    if (!addr || !port || f[3] !== want) continue;
    if (procNetAddress(addr) === target) ports.push(parseInt(port, 16));
  }
  return [...new Set(ports)].sort((a, b) => a - b);
}

/** The default IPv4 gateway in a /proc/net/route table, or null. */
export function parseDefaultGateway(text: string): string | null {
  for (const raw of text.split("\n").slice(1)) {
    const f = raw.trim().split(/\s+/);
    if (f[1] === "00000000" && f[2] && f[2] !== "00000000") return procNetAddress(f[2]);
  }
  return null;
}

/** `Name:\tvalue` lines of a /proc status file. */
export function parseStatus(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return out;
}

const CAP_FIELDS = ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"];

/** How a probe's child ended, as `execCapture` reports it. */
interface ChildResult {
  /** It ran and exited 0. */
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why it did not run to a clean exit: `ENOENT`, `timeout`, `exit 3`. */
  error: string | null;
  /** The program could not be started: `ENOENT`, `EACCES`. */
  spawnError: string | null;
}

export function defaultIsolationProbes(o: ProbeOptions = {}): IsolationProbes {
  const nodeBin = o.nodeBin ?? process.execPath;
  const slack = o.startSlackMs ?? 4000;
  // Asked at each probe, as `execCapture` does: a host binds its launcher before the self-test runs.
  const launcher = () => o.launcher ?? currentLauncher();

  /**
   * One child as `runAs`, through the launcher: its privilege drop, its own process group killed
   * as a tree at the bound, and a hold on the user until it has ended. `userNamespace`: the
   * sandbox step launcher only.
   */
  async function execAs(
    label: string,
    argv: string[],
    runAs: RunAs,
    timeoutMs: number,
    userNamespace = false,
  ): Promise<ChildResult> {
    const r = await launcher().exec({
      label: `probe:${label}`,
      argv,
      env: { PATH: "/usr/bin:/bin" },
      cwd: "/",
      as: runIdentity(runAs),
      timeoutMs,
      killGraceMs: 500,
      ...(userNamespace ? { local: { userNamespace: true } } : {}),
    });
    const error = r.spawnError
      ? r.spawnError
      : r.timedOut
        ? "timeout"
        : r.overflow
          ? "output too large"
          : r.code === 0
            ? null
            : r.signal
              ? `signal ${r.signal}`
              : `exit ${r.code}`;
    const stdout = Buffer.from(r.stdout).toString("utf8");
    return { ok: error === null, code: r.code, stdout, stderr: r.stderr, error, spawnError: r.spawnError };
  }

  /** A node child as `runAs`. */
  function runChild(script: string, args: string[], runAs: RunAs, timeoutMs: number) {
    return execAs("node", [nodeBin, "-e", script, ...args], runAs, timeoutMs + slack);
  }

  /** One node child as `runAs`, printing one outcome line. */
  async function childProbe(
    script: string,
    runAs: RunAs,
    host: string,
    port: number,
    timeoutMs: number,
  ): Promise<ConnectOutcome> {
    const res = await runChild(script, [host, String(port), String(timeoutMs)], runAs, timeoutMs);
    if (res.error === "timeout") return { kind: "timeout", ms: timeoutMs + slack };
    if (!res.ok)
      return {
        kind: "failed",
        reason: `${res.error}${res.stderr.trim() ? `: ${res.stderr.trim().slice(0, 160)}` : ""}`,
      };
    return parseConnectLine(res.stdout, timeoutMs);
  }

  return {
    // The child's own /proc/self/status, started exactly like a harness child.
    async childCaps(runAs) {
      const r = await execAs("child-caps", ["/bin/cat", "/proc/self/status"], runAs, 30_000);
      if (r.spawnError) throw new Error(`cap probe could not start: ${r.spawnError}`);
      if (r.code !== 0) throw new Error(`cap probe exited ${r.code}: ${r.stderr.trim().slice(0, 200)}`);
      const status = parseStatus(r.stdout);
      const caps: Record<string, string> = {};
      for (const f of CAP_FIELDS) {
        const v = status[f];
        if (v !== undefined) caps[f] = v;
      }
      return caps;
    },

    connectAs: (runAs, host, port, timeoutMs) =>
      childProbe(CONNECT_SCRIPT, runAs, host, port, timeoutMs),

    datagramAs: (runAs, host, port, timeoutMs) =>
      childProbe(DATAGRAM_SCRIPT, runAs, host, port, timeoutMs),

    connectSelf(host, port, timeoutMs) {
      return new Promise<ConnectOutcome>((resolve) => {
        const s = connect({ host, port });
        const done = (out: ConnectOutcome) => {
          clearTimeout(timer);
          s.destroy();
          resolve(out);
        };
        const timer = setTimeout(() => done({ kind: "timeout", ms: timeoutMs }), timeoutMs);
        s.on("connect", () => done({ kind: "connected" }));
        s.on("error", (e: NodeJS.ErrnoException) =>
          done({ kind: "error", code: e.code ?? "UNKNOWN" }),
        );
      });
    },

    listen(port, host = "127.0.0.1") {
      return new Promise<ProbeListener>((resolve, reject) => {
        let accepted = 0;
        const server = createServer((sock) => {
          accepted++;
          sock.destroy();
        });
        server.once("error", reject);
        server.listen({ host, port, exclusive: true }, () => {
          server.off("error", reject);
          const bound = server.address();
          resolve({
            port: bound && typeof bound === "object" ? bound.port : port,
            accepted: () => accepted,
            close: () => new Promise<void>((r) => server.close(() => r())),
          });
        });
      });
    },

    async ephemeralRange() {
      try {
        const [a, b] = (await readFile("/proc/sys/net/ipv4/ip_local_port_range", "utf8"))
          .trim()
          .split(/\s+/)
          .map(Number);
        return Number.isInteger(a) && Number.isInteger(b) ? [a!, b!] : null;
      } catch {
        // ignore: no range read: the caller falls back to the fixed candidates
        return null;
      }
    },

    async nameservers() {
      try {
        return parseResolvConf(await readFile("/etc/resolv.conf", "utf8"));
      } catch {
        // ignore: unreadable: the DNS line fails closed
        return null;
      }
    },

    async listenersOn(host) {
      // ignore: an unreadable table reads as null, and the DNS line fails closed
      const read = (f: string) => readFile(`/proc/net/${f}`, "utf8").catch(() => null);
      const [tcp = null, tcp6 = null, udp = null, udp6 = null] = await Promise.all(
        ["tcp", "tcp6", "udp", "udp6"].map(read),
      );
      if (tcp === null && tcp6 === null && udp === null && udp6 === null) return null;
      const all = (texts: (string | null)[], kind: "tcp" | "udp") => [
        ...new Set(texts.flatMap((x) => (x === null ? [] : parseProcNetListeners(x, host, kind)))),
      ];
      return { tcp: all([tcp, tcp6], "tcp"), udp: all([udp, udp6], "udp") };
    },

    async defaultGateway() {
      try {
        return parseDefaultGateway(await readFile("/proc/net/route", "utf8"));
      } catch {
        // ignore: unreadable: the gateway line fails closed
        return null;
      }
    },

    async ownStatus() {
      return parseStatus(await readFile("/proc/self/status", "utf8"));
    },

    async userNamespaceAs(runAs, timeoutMs) {
      const res = await execAs("userns", ["/usr/bin/unshare", "--user", "/bin/true"], runAs, timeoutMs);
      if (res.ok) return { kind: "created" };
      const detail = res.stderr.trim().slice(0, 160);
      if (res.error === "timeout" || res.code === null)
        return {
          kind: "failed",
          reason: `${res.error ?? "no exit code"}${detail ? `: ${detail}` : ""}`,
        };
      return { kind: "refused", detail: detail || `exit ${res.code}` };
    },

    async sandboxNetworkAs(runAs, q, timeoutMs) {
      const arg = JSON.stringify({ relayPort: q.relayPort, targets: q.targets, ms: timeoutMs });
      const argv = netnsArgv([nodeBin, "-e", SANDBOX_NETWORK_SCRIPT, arg], {
        uid: runAs.uid,
        relay: { port: q.relayPort, socket: q.socket },
        nodeBin,
      });
      // The interface listing, the self-connect, every target in turn and the relay each run
      // within `timeoutMs`. The namespace launcher makes the step's user namespace, so the drop
      // lets this one child make one.
      const budget = sandboxNetworkBudgetMs(q.targets.length, timeoutMs, slack);
      const res = await execAs("sandbox-network", argv, runAs, budget, true);
      if (!res.ok)
        return {
          kind: "failed",
          reason: `${res.error ?? `exit ${res.code}`}${res.stderr.trim() ? `: ${res.stderr.trim().slice(0, 200)}` : ""}`,
        };
      try {
        return parseSandboxNetwork(res.stdout);
      } catch (err) {
        return { kind: "failed", reason: errorMessage(err) };
      }
    },

    async readAs(runAs, file, timeoutMs) {
      const res = await runChild(READ_SCRIPT, [file], runAs, timeoutMs);
      if (!res.ok)
        return {
          kind: "failed",
          reason: `${res.error}${res.stderr.trim() ? `: ${res.stderr.trim().slice(0, 160)}` : ""}`,
        };
      return parseReadLine(res.stdout);
    },

    async readableFilesAs(runAs, roots, names, timeoutMs) {
      const arg = JSON.stringify({ roots, names, limit: READABLE_LIMIT });
      const res = await runChild(WALK_SCRIPT, [arg], runAs, timeoutMs);
      if (!res.ok)
        throw new Error(
          `${res.error}${res.stderr.trim() ? `: ${res.stderr.trim().slice(0, 160)}` : ""}`,
        );
      return parseReadableFiles(res.stdout);
    },

    localAddresses() {
      // Inside `then` so a throw still surfaces as a rejection, as it did when this was async.
      return Promise.resolve().then(() =>
        Object.values(networkInterfaces())
          .flatMap((xs) => xs ?? [])
          .filter((a) => a.family === "IPv4")
          .map((a) => a.address),
      );
    },

    async resolveHost(host) {
      const all = await lookup(host, { all: true });
      return [...new Set(all.map((a) => a.address))];
    },
  };
}
