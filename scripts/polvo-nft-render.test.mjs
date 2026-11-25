// The firewall template (deploy/workspace/polvo.nft) has two renderers: `deploy.sh install` on the
// homelab, which drops the harness check and sign-in uids' lines, and the workspace entrypoint,
// which fills them (dev-harness review N5). Each renderer's own sed lines are cut from its script
// and run here on the same values, so a change to one that the other lacks shows. No nft is needed.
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
  // `local` only works in a function; `install -d` makes the output's folder, here a temp one.
  return lines
    .slice(a, b + 1)
    .filter((l) => !/^\s*install -d /.test(l))
    .map((l) => l.replace(/^\s*local /, ""))
    .join("\n");
}

/** Runs a renderer's lines in bash with the given values; returns what it wrote. */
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

const homelab = cut(
  "deploy/homelab/deploy.sh",
  /untrusted_sed=\(-e/,
  /"\$HERE\/polvo\.nft" >"\$rendered"/,
).replace('>"$rendered"', '>"$OUT"');
const container = cut(
  "deploy/workspace/entrypoint.sh",
  /^untrusted_sed=\(-e/,
  />"\$RENDERED"$/,
).replace('>"$RENDERED"', '>"$OUT"');

const values = (untrusted, testport) => ({
  first: 61001,
  last: 61008,
  pool_first: 61001,
  pool_last: 61008,
  ufirst: untrusted ? 62001 : 0,
  ulast: untrusted ? 62004 : 0,
  testport,
  testurl: testport ? "postgres://t@127.0.0.1/t" : "",
  run_first: 20000,
  run_last: 20399,
  eph_first: 32768,
  eph_last: 60999,
  IMAGE_CHECK_UID: CHECK_UID,
  IMAGE_LOGIN_UID: LOGIN_UID,
  HERE: path.dirname(TEMPLATE),
  WS: path.dirname(TEMPLATE),
});

for (const [label, untrusted, testport] of [
  ["with sandbox users and a test Postgres", true, "5442"],
  ["without either", false, ""],
]) {
  test(`both renderers agree except the check and sign-in uids' lines, ${label}`, () => {
    const h = render("homelab", homelab, values(untrusted, testport)).split("\n");
    const c = render("container", container, values(untrusted, testport)).split("\n");
    const checkLine = new RegExp(`^\\s*meta skuid ${CHECK_UID} counter reject`);
    const loginLine = new RegExp(`^\\s*meta skuid ${LOGIN_UID} jump login_out$`);
    const uidLine = (l) => checkLine.test(l) || loginLine.test(l);
    // The container refuses the check uid everything and sends the sign-in uid to login_out; the
    // homelab has neither uid.
    assert.equal(c.filter((l) => checkLine.test(l)).length, 1);
    assert.equal(c.filter((l) => loginLine.test(l)).length, 1);
    assert.equal(
      h.filter((l) => /meta skuid (60998|60997|@CHECK_UID@|@LOGIN_UID@)/.test(l)).length,
      0,
    );
    assert.deepEqual(
      c.filter((l) => !uidLine(l)),
      h,
    );
    for (const out of [h, c]) {
      assert.ok(!out.join("\n").includes("@"), "a placeholder was left");
      // The header comment survives whole: no renderer deletes a line of prose.
      const header = readFileSync(TEMPLATE, "utf8")
        .split("\n")
        .filter((l) => l.startsWith("#"));
      for (const l of header) assert.ok(out.includes(l), `header line lost: ${l}`);
    }
  });
}
