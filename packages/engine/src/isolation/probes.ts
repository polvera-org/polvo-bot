// The real probes behind the boot self-test. Every child runs through the kernel's one privilege
// drop (`dropPrivileges`, `probeChildCaps`): this file builds no setpriv line of its own.
// Tests swap `setprivBin` for a stub, or replace a probe outright.
import { readFile } from "node:fs/promises";
import { connect, createServer } from "node:net";

import type { RunAs } from "@polvo/kernel";
import { dropPrivileges, execCapture, probeChildCaps } from "@polvo/kernel/harness";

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
  /** `unshare --user` as `runAs`, through the privilege drop: whether it made a user namespace. */
  userNamespaceAs(runAs: RunAs, timeoutMs: number): Promise<UserNamespaceOutcome>;
}

/** How `unshare --user /bin/true` as a run user ended. */
export type UserNamespaceOutcome =
  | { kind: "created" }
  | { kind: "refused"; detail: string }
  /** It did not run to an answer (no unshare, a timeout): proves nothing either way. */
  | { kind: "failed"; reason: string };

export interface ProbeOptions {
  /** Default `/usr/bin/setpriv`. Tests point it at a stub. */
  setprivBin?: string;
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

export function defaultIsolationProbes(o: ProbeOptions = {}): IsolationProbes {
  const nodeBin = o.nodeBin ?? process.execPath;
  const slack = o.startSlackMs ?? 4000;

  /** One node child as `runAs`, through the kernel's privilege drop, printing one outcome line. */
  async function childProbe(
    script: string,
    runAs: RunAs,
    host: string,
    port: number,
    timeoutMs: number,
  ): Promise<ConnectOutcome> {
    const cmd = dropPrivileges(
      nodeBin,
      ["-e", script, host, String(port), String(timeoutMs)],
      runAs,
      o.setprivBin,
    );
    // The command is already dropped: execCapture runs it as is, in its own process group,
    // killed as a tree at the outer bound.
    const res = await execCapture(cmd.bin, cmd.args, {
      env: { PATH: "/usr/bin:/bin" },
      cwd: "/",
      timeoutMs: timeoutMs + slack,
    });
    if (res.error === "timeout") return { kind: "timeout", ms: timeoutMs + slack };
    if (!res.ok)
      return {
        kind: "failed",
        reason: `${res.error}${res.stderr.trim() ? `: ${res.stderr.trim().slice(0, 160)}` : ""}`,
      };
    return parseConnectLine(res.stdout, timeoutMs);
  }

  return {
    childCaps: (runAs) => probeChildCaps(runAs, o.setprivBin ? { setprivBin: o.setprivBin } : {}),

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
        return null;
      }
    },

    async nameservers() {
      try {
        return parseResolvConf(await readFile("/etc/resolv.conf", "utf8"));
      } catch {
        return null;
      }
    },

    async listenersOn(host) {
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
        return null;
      }
    },

    async ownStatus() {
      return parseStatus(await readFile("/proc/self/status", "utf8"));
    },

    async userNamespaceAs(runAs, timeoutMs) {
      const cmd = dropPrivileges("/usr/bin/unshare", ["--user", "/bin/true"], runAs, o.setprivBin);
      const res = await execCapture(cmd.bin, cmd.args, {
        env: { PATH: "/usr/bin:/bin" },
        cwd: "/",
        timeoutMs,
      });
      if (res.ok) return { kind: "created" };
      const detail = res.stderr.trim().slice(0, 160);
      if (res.error === "timeout" || res.code === null)
        return {
          kind: "failed",
          reason: `${res.error ?? "no exit code"}${detail ? `: ${detail}` : ""}`,
        };
      return { kind: "refused", detail: detail || `exit ${res.code}` };
    },
  };
}
