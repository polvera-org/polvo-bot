// Launcher conformance. Every `Launcher` runs this: the local one as the developer's own user
// (packages/kernel/test/launcher.test.ts) and as a pool uid inside the workspace container
// (packages/engine/test/isolation/privilege-drop.test.ts); a sandbox launcher through
// `program` and a `group`. One check per invariant of the contract (harness/launcher.ts), with node
// as the program: no fixture files. A pid a child prints is looked up in this process's table
// only when the launcher's processes are in it (`orphan` set): a sandbox has its own pids.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";

import { sleep } from "@polvo/base";

import { linesOf } from "../../harness/jsonl.js";
import {
  HOST,
  LauncherError,
  runIdentity,
  type ExecSpec,
  type LaunchHandle,
  type LaunchIdentity,
  type LaunchSpec,
  type Launcher,
} from "../../harness/launcher.js";
import { addRunUserHold } from "../../harness/local/holds.js";
import { check, type ConformanceCase } from "./core.js";

export interface LauncherConformanceOptions {
  /**
   * Who the checked processes run as. Default: a run identity with no run user (development).
   * With a run user or a group, `sweep` is checked for real on it: nothing else may run as it meanwhile.
   */
  as?: LaunchIdentity;
  /** The path of `node` where a `run` process runs. Default: this process's own. */
  program?: string;
}

const NODE = process.execPath;
/** What an OS or an interpreter on the way may add to an exact env: macOS, and python's locale coercion under the user-namespace filter. */
const OS_ADDED = new Set(["__CF_USER_TEXT_ENCODING", "LC_CTYPE"]);
const ENV = { PATH: "/usr/bin:/bin", POLVO_LAUNCHER_PROBE: "a value with spaces" };

/** True while `pid` exists and is not a zombie (a different uid's process answers EPERM). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    // ignore: no /proc (macOS) or already gone; kill's answer stands
    return true;
  }
}

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (alive(pid) && Date.now() < end) await sleep(20);
  return !alive(pid);
}

async function readAll(handle: LaunchHandle): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of handle.stdout) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/** The first `n` lines of a handle's stdout, then the rest is left unread. */
async function firstLines(handle: LaunchHandle, n: number): Promise<string[]> {
  const out: string[] = [];
  for await (const line of linesOf(handle.stdout)) {
    out.push(line);
    if (out.length === n) break;
  }
  return out;
}

/** 1 MiB and a bit of lines mixing multi-byte characters, `\n` and `\r\n`. BIG_TEXT_JS builds the same text in the child. */
function bigText(): string {
  let s = "";
  for (let i = 0; s.length < 1 << 20; i++)
    s += `line ${i} \u00fcn\u00ef c\u00f8d\u00e9 \u2713 \ud83d\ude00${i % 3 ? "\n" : "\r\n"}`;
  return s;
}
const BIG_TEXT_JS =
  "let s='';for(let i=0;s.length<(1<<20);i++)s+='line '+i+' \\u00fcn\\u00ef c\\u00f8d\\u00e9 \\u2713 \\ud83d\\ude00'+(i%3?'\\n':'\\r\\n')";

/** What every check gets: the identity, spec builders, and the node command line. */
interface Ctx {
  as: LaunchIdentity;
  spawnSpec: (argv: string[], extra?: Partial<LaunchSpec>) => LaunchSpec;
  execSpec: (argv: string[], extra?: Partial<ExecSpec>) => ExecSpec;
  node: (script: string, ...args: string[]) => string[];
}

/** True when the launcher's processes are in this process's table: a spawn says so through `orphan`. */
async function sharesPids(l: Launcher, { spawnSpec, node }: Ctx): Promise<boolean> {
  const h = l.spawn(spawnSpec(node("")));
  await readAll(h);
  await h.exit;
  return h.orphan !== null;
}
type Add = (name: string, run: (l: Launcher) => Promise<void>, timeoutMs?: number) => void;

export function launcherConformance(
  make: () => Launcher,
  o: LauncherConformanceOptions = {},
): ConformanceCase[] {
  const as = o.as ?? runIdentity(null);
  const base = { label: "conformance", cwd: "/", as, folders: [] as const };
  const ctx: Ctx = {
    as,
    spawnSpec: (argv, extra = {}) => ({ ...base, argv, env: ENV, ...extra }),
    execSpec: (argv, extra = {}) => {
      const { folders: _f, ...rest } = base;
      return { ...rest, argv, env: ENV, timeoutMs: 15_000, ...extra };
    },
    node: (script, ...args) => [o.program ?? NODE, "-e", script, ...args],
  };
  const cases: ConformanceCase[] = [];
  const add: Add = (name, run, timeoutMs = 30_000) =>
    cases.push(check(`launcher: ${name}`, () => run(make()), timeoutMs));
  spawnChecks(add, ctx);
  execChecks(add, ctx);
  sweepChecks(add, ctx);
  return cases;
}

/** Invariants 1 to 4 through `spawn`: env and argv, refusals, start failures, stdin, output, cancel. */
function spawnChecks(add: Add, { spawnSpec, execSpec, node }: Ctx): void {
  add("the process sees exactly its env, and its argv as given, through no shell", async (l) => {
    process.env.POLVO_LAUNCHER_SENTINEL = "never-inherited";
    let out: Buffer;
    try {
      const h = l.spawn(
        spawnSpec(node("process.stdout.write(JSON.stringify({argv:process.argv.slice(1),env:process.env}))", "a b", "$HOME;`x`", "ünï")),
      );
      out = await readAll(h);
      assert.equal((await h.exit).code, 0);
    } finally {
      delete process.env.POLVO_LAUNCHER_SENTINEL;
    }
    const seen = JSON.parse(out.toString("utf8")) as { argv: string[]; env: Record<string, string> };
    assert.deepEqual(seen.argv, ["a b", "$HOME;`x`", "ünï"]);
    const extra = Object.keys(seen.env).filter((k) => !(k in ENV) && !OS_ADDED.has(k));
    assert.deepEqual(extra, [], "the process inherited variables it was not given");
    for (const [k, v] of Object.entries(ENV)) assert.equal(seen.env[k], v, `env ${k}`);
  });

  add("a malformed spec throws invalid_spec before anything starts; exec rejects with it", async (l) => {
    assert.throws(() => l.spawn(spawnSpec([])), LauncherError);
    assert.throws(() => l.spawn({ ...spawnSpec(node("")), cwd: "relative" }), LauncherError);
    await assert.rejects(l.exec(execSpec([])), LauncherError);
    await assert.rejects(l.exec({ ...execSpec(node("")), timeoutMs: 0 }), LauncherError);
  });

  add("a program that cannot start arrives in the exit, never as a throw", async (l) => {
    // A launcher that wraps the program (a privilege drop, a sandbox) starts the wrapper, which
    // then fails: `started` may be true, but the exit must say it failed.
    const h = l.spawn(spawnSpec(["/nonexistent/polvo-launcher-nope"]));
    await readAll(h);
    const exit = await h.exit;
    assert.ok(exit.spawnError || exit.code !== 0, "a missing program must not exit 0");
    if (!h.started) {
      assert.ok(exit.spawnError, "a process that never started must say why");
      assert.equal(h.orphan, null);
    }
    const r = await l.exec(execSpec(["/nonexistent/polvo-launcher-nope"]));
    assert.ok(r.spawnError || r.code !== 0, "a missing program must not exit 0");
  });

  add("stdin end: the input is written and stdin closed; open: it stays open for writes", async (l) => {
    const echo = node("let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write('['+s+']'))");
    const ended = l.spawn(spawnSpec(echo, { input: "hello" }));
    assert.equal((await readAll(ended)).toString(), "[hello]");
    const open = l.spawn(spawnSpec(echo, { stdin: "open" }));
    const reading = readAll(open);
    open.write("a");
    await sleep(50);
    open.write(new TextEncoder().encode("b"));
    open.end();
    assert.equal((await reading).toString(), "[ab]");
    open.write("dropped"); // after the end: does nothing
    assert.equal((await open.exit).code, 0);
  });

  add("output is ordered and complete: 1 MiB of mixed UTF-8 and CRLF lines", async (l) => {
    const text = bigText();
    const h = l.spawn(spawnSpec(node(`${BIG_TEXT_JS};process.stdout.write(s)`)));
    const got = await readAll(h);
    assert.equal((await h.exit).code, 0);
    assert.ok(got.equals(Buffer.from(text, "utf8")), "spawn output differs from what was written");
    const lines: string[] = [];
    // Cut every 997 bytes: many cuts fall inside a multi-byte character or between `\r` and `\n`.
    const pieces: Buffer[] = [];
    for (let i = 0; i < got.length; i += 997) pieces.push(got.subarray(i, i + 997));
    for await (const line of linesOf(Readable.from(pieces))) lines.push(line);
    assert.deepEqual(lines, text.split("\n").slice(0, -1).map((x) => x.replace(/\r$/, "")));
    const r = await l.exec(execSpec(node(`${BIG_TEXT_JS};process.stdout.write(s)`)));
    assert.ok(Buffer.from(r.stdout).equals(Buffer.from(text, "utf8")), "exec output differs");
    assert.equal(r.overflow, false);
  });

  add("cancel stops the tree, a grandchild that ignores SIGTERM too; twice is safe", async (l) => {
    const h = l.spawn(
      spawnSpec(
        node(
          "const c=require('node:child_process').spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{});process.stdout.write('ready\\\\n');setInterval(()=>{},1000)\"],{stdio:['ignore','inherit','ignore']});process.stdout.write(c.pid+'\\n');setInterval(()=>{},1000)",
        ),
      ),
    );
    assert.equal(h.started, true);
    const lines = await firstLines(h, 2);
    const grandchild = Number(lines.find((x) => /^\d+$/.test(x)));
    assert.ok(grandchild > 0 && lines.includes("ready"), `unexpected output: ${lines.join(" | ")}`);
    const started = Date.now();
    await h.cancel(200);
    assert.ok(Date.now() - started < 10_000, "cancel took too long");
    if (h.orphan) assert.ok(await goneWithin(grandchild, 5000), "the grandchild outlived cancel");
    if (h.orphan) assert.ok(await goneWithin(h.orphan.pid, 5000), "the process outlived cancel");
    assert.equal(h.cancelled(), true);
    await h.cancel(200);
    await h.exit;
  });
}

/** Invariants 3 and 5 through `exec`: leftovers, bounds, caps, streams, host. */
function execChecks(add: Add, ctx: Ctx): void {
  const { spawnSpec, execSpec, node } = ctx;
  add("exec leaves nothing behind, also a grandchild that kept its pipes", async (l) => {
    const local = await sharesPids(l, ctx);
    const leave = (stdio: string) =>
      node(
        `const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:${stdio}});process.stdout.write(c.pid+'\\n');setTimeout(()=>process.exit(0),100)`,
      );
    for (const stdio of ["'ignore'", "['ignore','inherit','inherit']"]) {
      const started = Date.now();
      const r = await l.exec(execSpec(leave(stdio)));
      assert.equal(r.code, 0, `stdio ${stdio}`);
      assert.ok(Date.now() - started < 10_000, `exec waited too long for pipes (${stdio})`);
      const pid = Number(Buffer.from(r.stdout).toString().trim());
      assert.ok(pid > 0, `stdio ${stdio}: no pid`);
      if (local) assert.ok(!alive(pid), `a grandchild outlived exec (stdio ${stdio})`);
    }
  });

  add("exec: the bound and an abort stop the tree and say so", async (l) => {
    const forever = node("setInterval(()=>{},1000)");
    const started = Date.now();
    const timed = await l.exec(execSpec(forever, { timeoutMs: 300, killGraceMs: 0 }));
    assert.equal(timed.timedOut, true);
    assert.equal(timed.aborted, false);
    assert.ok(Date.now() - started < 10_000, "the bound did not stop it");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const aborted = await l.exec(execSpec(forever, { signal: ac.signal }));
    assert.equal(aborted.aborted, true);
    assert.equal(aborted.timedOut, false);
  });

  add("exec: the output cap stops the tree (kill) or keeps the tail (tail)", async (l) => {
    const lots = node("process.stdout.write('a'.repeat(1<<16)+'END');setInterval(()=>{},1000)");
    const killed = await l.exec(execSpec(lots, { maxOutputBytes: 1024 }));
    assert.equal(killed.overflow, true);
    assert.ok(killed.stdout.length <= 1024);
    assert.equal(killed.timedOut, false, "over the cap must stop it, not the bound");
    const tail = await l.exec(
      execSpec(node("process.stdout.write('a'.repeat(1<<16)+'END')"), { maxOutputBytes: 100, overflow: "tail" }),
    );
    assert.equal(tail.overflow, true);
    assert.equal(tail.code, 0);
    assert.equal(Buffer.from(tail.stdout).toString(), `${"a".repeat(97)}END`);
  });

  add("exec: input and output streams, stderr tail and merge", async (l) => {
    const chunks: Buffer[] = [];
    const output = new Writable({
      write(c: Buffer, _e, cb) {
        chunks.push(c);
        cb();
      },
    });
    const r = await l.exec(
      execSpec(node("process.stdin.pipe(process.stdout);process.stderr.write('warn')"), {
        input: Readable.from([Buffer.from("ab"), Buffer.from("cd")]),
        output,
      }),
    );
    assert.equal(r.code, 0);
    assert.equal(Buffer.concat(chunks).toString(), "abcd");
    assert.equal(r.stdout.length, 0);
    assert.equal(r.stderr, "warn");
    assert.ok(output.writableFinished, "exec resolved before its output was flushed");
    assert.equal(output.listenerCount("error"), 0, "exec left its error listener on a flushed output");
    const merged = await l.exec(execSpec(node("process.stdout.write('o');process.stderr.write('e')"), { stderr: "merge" }));
    assert.equal(Buffer.from(merged.stdout).toString().split("").sort().join(""), "eo");
    assert.equal(merged.stderr, "");
  });

  add("exec: an output that fails stops the tree and fails the outcome, never as an uncaught error", async (l) => {
    const enospc = () => Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    let seen = "";
    const failing = new Writable({
      write(_c, _e, cb) {
        cb(enospc());
      },
    });
    const started = Date.now();
    const r = await l.exec(
      execSpec(
        node(
          "const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});process.stdout.write(process.pid+' '+c.pid+'\\n');setInterval(()=>{},1000)",
        ),
        {
          output: failing,
          onOutput(chunk, stream) {
            if (stream === "stdout") seen += Buffer.from(chunk).toString();
          },
        },
      ),
    );
    assert.equal(r.outputError, "ENOSPC");
    assert.equal(r.timedOut, false, "the failed output must stop it, not the bound");
    assert.ok(Date.now() - started < 10_000, "the failed output did not stop it");
    const pids = seen.trim().split(" ").map(Number);
    assert.equal(pids.length, 2, `unexpected output: ${seen}`);
    if (await sharesPids(l, ctx))
      for (const pid of pids) assert.ok(await goneWithin(pid, 5000), `${pid} outlived the failed output`);
    // Failing only at the flush, after the command exited 0: still a failure, never a clean run.
    const late = new Writable({
      write(_c, _e, cb) {
        cb();
      },
      final(cb) {
        cb(enospc());
      },
    });
    const flushed = await l.exec(execSpec(node("process.stdout.write('token')"), { output: late }));
    assert.equal(flushed.outputError, "ENOSPC");
  });

  add("exec: onOutput gets each stream's chunks, tagged; stderr stays in the tail and out of stdout", async (l) => {
    const seen: Record<"stdout" | "stderr", string> = { stdout: "", stderr: "" };
    const r = await l.exec(
      execSpec(node("process.stdout.write('o1');process.stderr.write('e1\\n');process.stderr.write('e2\\n')"), {
        onOutput(chunk, stream) {
          seen[stream] += Buffer.from(chunk).toString();
        },
      }),
    );
    assert.equal(r.code, 0);
    assert.equal(seen.stdout, "o1");
    assert.equal(seen.stderr, "e1\ne2\n", "stderr chunks must reach onOutput, not only the tail");
    assert.equal(r.stderr, "e1\ne2\n");
    assert.equal(Buffer.from(r.stdout).toString(), "o1");
    const h = l.spawn(spawnSpec(node("process.stdout.write('o');process.stderr.write('e')")));
    assert.equal((await readAll(h)).toString(), "o");
    assert.equal((await h.exit).stderrTail, "e");
  });

  add("host runs on the host, as the app's own user", async (l) => {
    if (typeof process.getuid !== "function") return;
    const r = await l.exec({
      ...execSpec([NODE, "-e", "process.stdout.write(String(process.getuid()))"]),
      as: HOST,
    });
    assert.equal(Buffer.from(r.stdout).toString(), String(process.getuid()));
  });

}

/** Invariant 8 through `sweep`: refusals, and with a run user or a group, a real sweep. */
function sweepChecks(add: Add, { as, spawnSpec, node }: Ctx): void {
  add("sweep refuses the host and the app's own user, takes no hold and starts no exec", async (l) => {
    const held: unknown[] = [];
    const remove = addRunUserHold((runAs) => {
      held.push(runAs);
      return Promise.resolve(() => {});
    });
    try {
      await assert.rejects(l.sweep(HOST, { graceMs: 0 }));
      await assert.rejects(l.sweep(runIdentity(null), { graceMs: 0 }));
      if (as.kind !== "run" || (!as.runAs && !as.group)) return;
      const h = l.spawn(spawnSpec(node("setInterval(()=>{},1000)")));
      assert.ok(h.started, "the process did not start");
      assert.equal(await l.sweep(as, { graceMs: 300 }), true);
      if (h.orphan) assert.ok(await goneWithin(h.orphan.pid, 5000), "the sweep left the process");
      await h.exit;
      assert.equal(await l.sweep(as, { graceMs: 0 }), true);
      assert.deepEqual(held, [], "sweep took a run-user hold");
    } finally {
      remove();
    }
  });
}
