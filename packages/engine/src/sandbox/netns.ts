// A network of its own for each sandbox step (docs/plans/sandbox-netns.spike.md). The step runs in
// a fresh user and network namespace: the only usable interface is a loopback of its own (so a test
// server and its client meet; with tunnel modules loaded the kernel also adds its fallback devices,
// tunl0, gre0, sit0 and others, down and without an address, and the boot self-test fails if any
// is up or addressed), and nothing else is reachable: not the API or its proxies, not
// Postgres, not the LAN, not the internet, not another slot. A step that may use the registry
// reaches the egress proxy through a relay inside the namespace, 127.0.0.1:<proxy port> to the
// proxy's unix socket; the mount namespace is shared, so the socket's path is the same inside.
//
// The command line, already dropped to the slot uid (setpriv, prlimit) by the caller:
//
//   unshare -rn  node -e LAUNCHER <uid> <relay port|-> <socket|-> -- argv...
//
// `unshare -rn` maps the slot uid to root in the new user namespace, which owns the new network
// namespace, so the launcher may bring `lo` up. The launcher then starts the relay (when asked)
// and the command under a nested user namespace that maps the slot uid back to itself, so the
// command runs as the slot uid with no capability, through `NO_USERNS` (kernel harness/proc.ts), so
// neither it nor anything it starts can make a user namespace of its own, and with it CAP_NET_ADMIN
// over nf_tables (review M1). It fails closed: when a namespace or `lo`
// cannot be set up, the step fails; it never runs on the container's network.
//
// The caller must pass `allowUserNamespace` to the privilege drop: every other run-user child gets
// NO_USERNS outside. The seccomp profile allows `unshare` and `clone` with CLONE_NEWUSER and
// CLONE_NEWNET only (deploy/workspace/seccomp.json); AppArmor stays docker-default, which allows the user namespace.
// Kept apart from the slot code so the agent's computer can reuse it later.
import { NO_USERNS, PYTHON_BIN } from "@polvo/kernel/harness";

export const UNSHARE = "/usr/bin/unshare";
/** iproute2's `ip` (Debian: /bin/ip, the same file as /usr/bin/ip). */
export const IP = "/bin/ip";
/** The launcher's exit code when the namespace could not be set up. */
export const NETNS_SETUP_FAILED = 125;

/** Where a step's relay listens (inside its namespace) and what it relays to. */
export interface NetnsRelay {
  /** 127.0.0.1:<port> inside the namespace: the port of the proxy URL the step was given. */
  port: number;
  /** The egress proxy's unix socket. */
  socket: string;
}

/**
 * The launcher, run by node as root of the new user namespace. Arguments: uid, relay port or `-`,
 * socket or `-`, `--`, the command. Fixed text: nothing of a step is in it.
 */
export const NETNS_LAUNCHER = [
  "const cp=require('node:child_process'),net=require('node:net');",
  "const a=process.argv.slice(1),i=a.indexOf('--');",
  "const [uid,port,sock]=a.slice(0,i),cmd=a.slice(i+1);",
  "const fail=(m)=>{process.stderr.write('polvo sandbox: '+m+'\\n');process.exit(" +
    String(NETNS_SETUP_FAILED) +
    ");};",
  "if(i<0||!/^\\d+$/.test(uid||'')||!cmd.length)fail('bad launcher arguments');",
  `try{cp.execFileSync('${IP}',['link','set','lo','up'],{stdio:['ignore','ignore','pipe']});}`,
  "catch(e){fail('could not bring up the loopback of the network namespace: '+String(e.stderr||e.message).trim());}",
  "const run=()=>{",
  `const c=cp.spawn('${UNSHARE}',['--user','--map-user='+uid,'--map-group='+uid,'--','${PYTHON_BIN}',...${JSON.stringify(NO_USERNS)},...cmd],{stdio:'inherit'});`,
  "c.on('error',(e)=>fail('could not start the command: '+e.message));",
  "c.on('exit',(code,sig)=>process.exit(code??128+(require('node:os').constants.signals[sig]||9)));",
  "};",
  "if(port==='-')run();else{",
  "const s=net.createServer((c)=>{const u=net.connect(sock);c.pipe(u).pipe(c);",
  "const end=()=>{c.destroy();u.destroy();};c.on('error',end);u.on('error',end);c.on('close',end);u.on('close',end);});",
  "s.on('error',(e)=>fail('could not start the proxy relay: '+e.message));",
  "s.listen(Number(port),'127.0.0.1',run);}",
].join("");

/**
 * `argv` wrapped to run in a fresh user and network namespace as `uid`, with a relay to the
 * egress proxy when `relay` is given. The caller drops to `uid` first (setpriv) and applies the
 * limits; this adds only the namespace steps.
 */
export function netnsArgv(
  argv: readonly string[],
  o: { uid: number; relay: NetnsRelay | null; nodeBin?: string },
): string[] {
  if (!Number.isInteger(o.uid) || o.uid <= 0) throw new Error("invalid sandbox uid");
  if (o.relay && (!Number.isInteger(o.relay.port) || o.relay.port < 1 || o.relay.port > 65535 || !o.relay.socket))
    throw new Error("invalid sandbox relay");
  return [
    UNSHARE,
    "--user",
    "--map-root-user",
    "--net",
    "--",
    o.nodeBin ?? process.execPath,
    "-e",
    NETNS_LAUNCHER,
    String(o.uid),
    o.relay ? String(o.relay.port) : "-",
    o.relay ? o.relay.socket : "-",
    "--",
    ...argv,
  ];
}
