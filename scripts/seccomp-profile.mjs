#!/usr/bin/env node
// Rebuilds or checks deploy/workspace/seccomp.json from Docker's default seccomp profile
// (deploy/workspace/README.md, "The seccomp profile").
//
//   node scripts/seccomp-profile.mjs            check: the file equals the newest pinned default
//                                               with the namespace changes, and it allows
//                                               nothing that an older pinned default refuses
//   node scripts/seccomp-profile.mjs --write    rewrite the file from the newest pinned default
//
// It fetches each pinned `seccomp/default.json` from github.com/moby/profiles and refuses to go on
// unless the file's git blob hash is the pinned one. To move to a newer upstream version, add it to
// PINS (last is the base), run --write, read the diff, and update the README.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROFILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../deploy/workspace/seccomp.json",
);

/** Every default an engine we support builds in, oldest first. The last one is the base. */
const PINS = [
  // Docker Engine 29.1.3 (Docker Desktop): moby go.mod pins v0.1.0.
  {
    tag: "seccomp/v0.1.0",
    commit: "c936cc7b4074219137bc0bee45670f5e4618d462",
    blob: "dafe5cf6a6a3e7f4766037ed0366631b06968160",
  },
  // Docker Engine 29.9.3 (the homelab): v0.2.4.
  {
    tag: "seccomp/v0.2.4",
    commit: "245180c51918481c0525424b3ee025d2b435d46c",
    blob: "77df9d19e844f4403e41e401aca25ab28861e317",
  },
  // The newest release, and the strictest: it also refuses the obsolete socket families.
  {
    tag: "seccomp/v0.3.0",
    commit: "4b8214fc4971e06172938a1f1554ccff6647ee80",
    blob: "6e5e47e242892aaa290f916ba1045f9213ef0b84",
  },
];

const NAMESPACE_SYSCALLS = ["clone", "clone3", "unshare"];
/**
 * Every namespace flag of `clone` (0x7E020000) but CLONE_NEWUSER (0x10000000) and CLONE_NEWNET
 * (0x40000000): `(flags & mask) == 0` lets `clone` make a user and a network namespace, nothing
 * else. `unshare` also takes CLONE_NEWTIME (0x80; in `clone` that bit is part of the exit signal).
 */
const USER_NET_MASK = 0x2e020000;
const CLONE_NEWTIME = 0x80;
const masked = (index, mask = USER_NET_MASK) => [{ index, value: mask, valueTwo: 0, op: "SCMP_CMP_MASKED_EQ" }];
const S390 = { arches: ["s390", "s390x"] };
/** The fourth change: sandbox steps (engine sandbox/netns.ts) run in a user and a network namespace. */
const USER_NET_RULES = [
  {
    names: ["unshare"],
    action: "SCMP_ACT_ALLOW",
    args: masked(0, USER_NET_MASK | CLONE_NEWTIME),
    comment:
      "polvo: sandbox steps (engine sandbox/netns.ts) need a user and a network namespace. The mask is every namespace flag but CLONE_NEWUSER and CLONE_NEWNET (CLONE_NEWTIME included); none of them may be set. docs/plans/sandbox-netns.spike.md",
  },
  {
    names: ["clone"],
    action: "SCMP_ACT_ALLOW",
    args: masked(0),
    comment: "polvo: as unshare above, for clone with CLONE_NEWUSER or CLONE_NEWNET",
    excludes: S390,
  },
  {
    names: ["clone"],
    action: "SCMP_ACT_ALLOW",
    args: masked(1),
    comment: "polvo: as above; s390 parameter ordering for clone is different",
    includes: S390,
  },
];

async function fetchPinned({ tag, commit, blob }) {
  const url = `https://raw.githubusercontent.com/moby/profiles/${commit}/seccomp/default.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${tag}: GET ${url} answered ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
  if (got !== blob) throw new Error(`${tag}: blob ${got}, expected ${blob}`);
  return JSON.parse(body.toString("utf8"));
}

const hasCap = (r, key) => (r[key]?.caps ?? []).includes("CAP_SYS_ADMIN");
const withoutCap = (sel) => {
  const caps = (sel.caps ?? []).filter((c) => c !== "CAP_SYS_ADMIN");
  const { caps: _drop, ...rest } = sel;
  const out = caps.length > 0 ? { ...rest, caps } : rest;
  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * Docker's default with the namespace changes: no namespace syscall in the CAP_SYS_ADMIN allow
 * list, the masked-flags `clone` rules and the `clone3` ENOSYS rule apply to holders of
 * CAP_SYS_ADMIN too, and USER_NET_RULES follow the `clone` rules. Throws if upstream no longer has
 * the shape these changes expect.
 */
function derive(upstream) {
  const out = structuredClone(upstream);
  let adminList = 0;
  let excluded = 0;
  for (const r of out.syscalls) {
    if (hasCap(r, "includes") && r.action === "SCMP_ACT_ALLOW" && r.names.length > 1) {
      r.names = r.names.filter((n) => !NAMESPACE_SYSCALLS.includes(n));
      adminList += 1;
    }
    if (hasCap(r, "excludes") && r.names.some((n) => NAMESPACE_SYSCALLS.includes(n))) {
      const ex = withoutCap(r.excludes);
      if (ex) r.excludes = ex;
      else delete r.excludes;
      excluded += 1;
    }
  }
  // The single-name CAP_SYS_ADMIN rules for namespace syscalls go entirely.
  out.syscalls = out.syscalls.filter(
    (r) => !(hasCap(r, "includes") && r.names.every((n) => NAMESPACE_SYSCALLS.includes(n))),
  );
  if (adminList !== 1 || excluded !== 3) {
    throw new Error(`upstream changed shape (admin lists ${adminList}, excludes ${excluded})`);
  }
  const lastClone = out.syscalls.findLastIndex((r) => r.names.length === 1 && r.names[0] === "clone");
  if (lastClone < 0) throw new Error("upstream changed shape (no clone rule)");
  out.syscalls.splice(lastClone + 1, 0, ...structuredClone(USER_NET_RULES));
  return out;
}

/** The (syscall, rule) pairs of a profile, socket rules aside. */
function pairs(profile) {
  const set = new Set();
  for (const { names, ...rule } of profile.syscalls) {
    for (const n of names) if (n !== "socket") set.add(`${n} ${JSON.stringify(rule)}`);
  }
  return set;
}

/** The socket families (arg0, 0..63) a profile allows, from its unconditional socket rules. */
function socketFamilies(profile) {
  const ops = {
    SCMP_CMP_EQ: (a, v) => a === v,
    SCMP_CMP_NE: (a, v) => a !== v,
    SCMP_CMP_LT: (a, v) => a < v,
  };
  const allowed = new Set();
  for (const r of profile.syscalls) {
    if (!r.names.includes("socket")) continue;
    if (r.names.length !== 1 || r.includes || r.excludes || r.action !== "SCMP_ACT_ALLOW") {
      throw new Error(`unexpected socket rule ${JSON.stringify(r)}`);
    }
    const args = r.args ?? [];
    if (args.some((a) => a.index !== 0 || !ops[a.op]))
      throw new Error(`unexpected socket args ${JSON.stringify(args)}`);
    for (let f = 0; f < 64; f += 1) if (args.every((a) => ops[a.op](f, a.value))) allowed.add(f);
  }
  return allowed;
}

/** Fails if `ours` allows a socket family or a (syscall, rule) pair that `theirs` does not. */
function notWider(ours, theirs, tag) {
  const problems = [];
  const t = pairs(derive(theirs));
  for (const p of pairs(ours)) if (!t.has(p)) problems.push(`${tag} has no rule ${p}`);
  const fam = socketFamilies(theirs);
  for (const f of socketFamilies(ours))
    if (!fam.has(f)) problems.push(`${tag} refuses socket family ${f}`);
  return problems;
}

const defaults = [];
for (const pin of PINS) defaults.push(await fetchPinned(pin));
const want = derive(defaults.at(-1));
const text = `${JSON.stringify(want, null, "\t")}\n`;

if (process.argv.includes("--write")) {
  writeFileSync(PROFILE, text);
  console.log(`wrote ${PROFILE} from ${PINS.at(-1).tag}`);
}
const problems = [];
if (readFileSync(PROFILE, "utf8") !== text) {
  problems.push(`seccomp.json is not ${PINS.at(-1).tag} with the namespace changes (run --write)`);
}
const ours = JSON.parse(readFileSync(PROFILE, "utf8"));
defaults.forEach((d, i) => problems.push(...notWider(ours, d, PINS[i].tag)));
for (const p of problems) console.error(p);
if (problems.length > 0) process.exit(1);
console.log(
  `ok: ${PINS.at(-1).tag} with the namespace changes; not wider than ${PINS.map((p) => p.tag).join(", ")}`,
);
