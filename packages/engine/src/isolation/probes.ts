// The real probes behind the boot self-test. Every child runs through the kernel's one privilege
// drop (`dropPrivileges`, `probeChildCaps`): this file builds no setpriv line of its own.
// Tests swap `setprivBin` for a stub, or replace a probe outright.
import { readFile } from "node:fs/promises";
import { connect, createServer } from "node:net";

import type { RunAs } from "@polvo/kernel";
import { dropPrivileges, execCapture, probeChildCaps } from "@polvo/kernel/harness";

/** How one TCP connection attempt ended. */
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
  /** A listener on 127.0.0.1:`port` that counts what it accepts. Rejects when the port is taken. */
  listen(port: number): Promise<ProbeListener>;
  /** `net.ipv4.ip_local_port_range`. Null when it cannot be read. */
  ephemeralRange(): Promise<[number, number] | null>;
  /** The resolvers a lookup would ask (`/etc/resolv.conf`). Null when it cannot be read. */
  nameservers(): Promise<string[] | null>;
}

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

export function defaultIsolationProbes(o: ProbeOptions = {}): IsolationProbes {
  const nodeBin = o.nodeBin ?? process.execPath;
  const slack = o.startSlackMs ?? 4000;
  return {
    childCaps: (runAs) => probeChildCaps(runAs, o.setprivBin ? { setprivBin: o.setprivBin } : {}),

    async connectAs(runAs, host, port, timeoutMs) {
      const cmd = dropPrivileges(
        nodeBin,
        ["-e", CONNECT_SCRIPT, host, String(port), String(timeoutMs)],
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
    },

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

    listen(port) {
      return new Promise<ProbeListener>((resolve, reject) => {
        let accepted = 0;
        const server = createServer((sock) => {
          accepted++;
          sock.destroy();
        });
        server.once("error", reject);
        server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
          server.off("error", reject);
          resolve({
            port,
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
  };
}
