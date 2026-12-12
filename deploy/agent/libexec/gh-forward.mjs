#!/usr/bin/env node
// Forwards one gh command to the host broker. The GitHub token never enters this process.
//
// gh runs on the host, in an empty folder, so it cannot read a file here by path. A file named in
// --body-file, --notes-file, --input or `-F field=@file` is read here, as the run's user, and sent
// as text. The checkout's GitHub repository and branch go with the command, so `gh pr view` and
// `gh pr create` find them. stdin is read only when an argument asks for it (`-`, `@-`).
import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { stdin } from "node:process";

const rules = "Rules: /opt/polvo/agent/README.md";
const fail = (text) => {
  process.stderr.write(`polvo: ${text}\n${rules}\n`);
  process.exit(1);
};
const MAX = 1_000_000;

const url = process.env.POLVO_BROKER_URL ?? "";
const file = process.env.POLVO_BROKER_TOKEN_FILE ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:[0-9]{1,5})?\/?$/.test(url)) {
  fail("the GitHub broker is not on this run, so gh did not run.");
}

let token = "";
try {
  token = readFileSync(file, "utf8").trim();
} catch {
  token = "";
}
if (!/^[0-9a-f]{64}$/.test(token)) {
  fail("no GitHub credential for this run, so gh did not run. Ask the owner to connect GitHub for this space.");
}

function readText(p) {
  try {
    if (statSync(p).size > MAX) fail(`${p} is too large, so gh did not run.`);
    return readFileSync(p, "utf8");
  } catch {
    return fail(`could not read ${p}, so gh did not run.`);
  }
}

/** The checkout's `.git` folder (a worktree's `.git` file is followed), or null. */
function gitDir(from) {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const dotgit = path.join(dir, ".git");
    if (existsSync(dotgit)) {
      if (statSync(dotgit).isDirectory()) return dotgit;
      const m = /^gitdir: (.+)$/m.exec(readFileSync(dotgit, "utf8"));
      return m ? path.resolve(dir, m[1].trim()) : null;
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** `owner/repo` of origin and the branch HEAD is on. Best effort: the host checks both. */
function checkout() {
  try {
    const git = gitDir(process.cwd());
    if (!git) return {};
    const head = /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(path.join(git, "HEAD"), "utf8"));
    const common = existsSync(path.join(git, "commondir"))
      ? path.resolve(git, readFileSync(path.join(git, "commondir"), "utf8").trim())
      : git;
    const config = readFileSync(path.join(common, "config"), "utf8");
    const origin = /\[remote "origin"\]([^[]*)/.exec(config)?.[1] ?? "";
    const remote = /^\s*url\s*=\s*(.+)$/m.exec(origin)?.[1]?.trim() ?? "";
    const gh = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(remote);
    return { ...(head ? { branch: head[1].trim() } : {}), ...(gh ? { repo: `${gh[1]}/${gh[2]}` } : {}) };
  } catch {
    return {};
  }
}

const argv = process.argv.slice(2);
const command = argv.find((a, i) => !a.startsWith("-") && argv[i - 1] !== "-R" && argv[i - 1] !== "--repo");
const isApi = command === "api";
const args = [];
let fileInput = null;
let wantsStdin = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--") {
    args.push(...argv.slice(i));
    break;
  }
  const eq = a.startsWith("--") ? a.indexOf("=") : -1;
  const name = eq > 0 ? a.slice(0, eq) : a;
  const inline = eq > 0 ? a.slice(eq + 1) : null;
  const next = () => (inline !== null ? inline : argv[++i]);
  if (name === "--body-file" || name === "--notes-file" || (a === "-F" && !isApi)) {
    const p = next();
    if (p === undefined || p === "-") {
      args.push(name, "-");
      wantsStdin = true;
    } else args.push(`${name === "--notes-file" ? "--notes" : "--body"}=${readText(p)}`);
    continue;
  }
  if (isApi && name === "--input") {
    const p = next();
    if (p !== undefined && p !== "-") fileInput = readText(p);
    else wantsStdin = true;
    args.push("--input", "-");
    continue;
  }
  if (isApi && (a === "-F" || name === "--field")) {
    const v = next() ?? "";
    const at = v.indexOf("=@");
    if (at > 0 && v.slice(at + 2) !== "-") args.push(`--raw-field=${v.slice(0, at)}=${readText(v.slice(at + 2))}`);
    else {
      args.push("--field", v);
      if (v.endsWith("=@-")) wantsStdin = true;
    }
    continue;
  }
  if (a === "-" || a.endsWith("=-") || a.endsWith("@-")) wantsStdin = true;
  args.push(a);
}

const chunks = [];
if (wantsStdin && fileInput === null && !stdin.isTTY) {
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > MAX) fail("that input is too large, so gh did not run.");
    chunks.push(chunk);
  }
}
const input = fileInput ?? Buffer.concat(chunks).toString("utf8");

const body = JSON.stringify({ args, stdin: input, ...checkout() });
if (Buffer.byteLength(body) > MAX) fail("that command is too large, so gh did not run.");
const target = new URL("/broker/gh", url.endsWith("/") ? url : `${url}/`);
const req = http.request(
  target,
  {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    },
  },
  (res) => {
    const out = [];
    res.on("data", (c) => out.push(c));
    res.on("end", () => {
      const text = Buffer.concat(out).toString("utf8");
      if (res.statusCode !== 200) {
        process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
        process.exit(1);
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        process.stderr.write(text);
        process.exit(1);
      }
      if (typeof parsed.stdout === "string" && parsed.stdout) process.stdout.write(parsed.stdout);
      if (typeof parsed.stderr === "string" && parsed.stderr) process.stderr.write(parsed.stderr);
      process.exit(Number.isInteger(parsed.code) ? parsed.code : 1);
    });
  },
);
req.on("error", () => fail("the GitHub broker did not answer, so gh did not run."));
req.setTimeout(90_000, () => req.destroy());
req.end(body);
