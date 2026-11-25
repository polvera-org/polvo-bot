// The firewall template (deploy/workspace/polvo.nft) is rendered by the workspace entrypoint. Its
// sed lines are cut from entrypoint.sh and run here on fixed values, so a placeholder the
// renderer misses, a uid line it drops, or a prose line it deletes shows. No nft is needed.
//
//   node --test scripts/polvo-nft-render.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = path.join(ROOT, "deploy/workspace/polvo.nft");
const tmp = mkdtempSync(path.join(tmpdir(), "polvo-nft-render-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const CHECK_UID = 60998;
const LOGIN_UID = 60997;

/** The lines of `file` from the one matching `from` to the one matching `to`, both included. */
function cut(file, from, to) {
  const lines = readFileSync(path.join(ROOT, file), "utf8").split("\n");
  const a = lines.findIndex((l) => from.test(l));
  const b = lines.findIndex((l, i) => i > a && to.test(l));
  assert.ok(a >= 0 && b > a, `${file}: the render lines were not found`);
  // `install -d` makes the output's folder, here a temp one.
  return lines
    .slice(a, b + 1)
    .filter((l) => !/^\s*install -d /.test(l))
    .join("\n");
}

/** Runs the renderer's lines in bash with the given values; returns what it wrote. */
function render(name, snippet, vars) {
  const out = path.join(tmp, `${name}.nft`);
  const set = Object.entries({ ...vars, OUT: out })
    .map(([k, v]) => `${k}=${JSON.stringify(String(v))}`)
    .join("\n");
  execFileSync("bash", ["-c", `set -eu\n${set}\n${snippet}`], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return readFileSync(out, "utf8");
}

const container = cut(
  "deploy/workspace/entrypoint.sh",
  /^untrusted_sed=\(-e/,
  />"\$RENDERED"$/,
).replace('>"$RENDERED"', '>"$OUT"');

const values = (untrusted, testport) => ({
  pool_first: 61001,
  pool_last: 61008,
  ufirst: untrusted ? 62001 : 0,
  ulast: untrusted ? 62004 : 0,
  testport,
  run_first: 20000,
  run_last: 20399,
  eph_first: 32768,
  eph_last: 60999,
  IMAGE_CHECK_UID: CHECK_UID,
  IMAGE_LOGIN_UID: LOGIN_UID,
  WS: path.dirname(TEMPLATE),
});

for (const [label, untrusted, testport] of [
  ["with sandbox users and a test Postgres", true, "5442"],
  ["without either", false, ""],
]) {
  test(`the entrypoint fills every placeholder and keeps the prose, ${label}`, () => {
    const c = render("container", container, values(untrusted, testport)).split("\n");
    const text = c.join("\n");
    assert.ok(!text.includes("@"), "a placeholder was left");
    // The check uid is refused everything; the sign-in uid goes to login_out.
    assert.equal(c.filter((l) => new RegExp(`^\\s*meta skuid ${CHECK_UID} counter reject`).test(l)).length, 1);
    assert.equal(c.filter((l) => new RegExp(`^\\s*meta skuid ${LOGIN_UID} jump login_out$`).test(l)).length, 1);
    assert.equal(c.filter((l) => /^\s*meta skuid 61001-61008 jump harness_out$/.test(l)).length, 1);
    assert.equal(c.filter((l) => /^\s*meta skuid 62001-62004 jump untrusted_out$/.test(l)).length, untrusted ? 1 : 0);
    // IPv4 and IPv6: two lines each.
    const rules = c.filter((l) => !/^\s*#/.test(l));
    assert.equal(rules.filter((l) => /tcp dport 5442 accept/.test(l)).length, testport ? 2 : 0);
    assert.equal(rules.filter((l) => /tcp dport 20000-20399 accept/.test(l)).length, 2);
    assert.equal(rules.filter((l) => /tcp dport 32768-60999 accept/.test(l)).length, 2);
    // Every comment line survives whole: no placeholder deletion takes a line of prose with it.
    const comments = readFileSync(TEMPLATE, "utf8")
      .split("\n")
      .filter((l) => /^\s*#/.test(l));
    for (const l of comments) assert.ok(c.includes(l), `comment line lost: ${l}`);
  });
}
