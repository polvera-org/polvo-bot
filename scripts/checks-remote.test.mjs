// node --test scripts/checks-remote.test.mjs
// checks-remote.mjs: the hosts file, the host it picks, and the commands it sends. No ssh here.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  MIRROR,
  knowsScope,
  launcherCommand,
  packOptions,
  pickHost,
  quote,
  readHosts,
  startedRun,
} from "./checks-remote.mjs";

const CONFIG = readHosts(
  JSON.stringify({
    default: "big",
    overflow: "small",
    hosts: {
      big: { ssh: "user@big.example", sudo: true },
      small: { ssh: "root@small.example", runAs: "owner", scopes: ["step"], limit: "50%" },
    },
  }),
);
const SHA = "a".repeat(40);
const BASE = "b".repeat(40);

describe("hosts", () => {
  test("a hosts file names an ssh destination per host, and only known scopes and users", () => {
    assert.throws(() => readHosts('{"hosts":{"x":{"ssh":"a b"}}}'), /user@host/);
    assert.throws(() => readHosts('{"hosts":{"x":{"ssh":"a@b","runAs":"Root;"}}}'), /runAs/);
    assert.throws(() => readHosts('{"hosts":{"x":{"ssh":"a@b","scopes":["all"]}}}'), /scope all/);
    assert.throws(() => readHosts('{"default":"y","hosts":{"x":{"ssh":"a@b"}}}'), /not listed/);
  });

  test("the default host; auto overflows a step to the light host when the default is full", () => {
    assert.equal(pickHost(CONFIG, undefined, "full"), "big");
    assert.equal(pickHost(CONFIG, "auto", "step"), "big");
    const busy = (name) => name !== "big";
    assert.equal(pickHost(CONFIG, "auto", "step", busy), "small");
    // A full run never overflows: the light host takes steps only.
    assert.equal(pickHost(CONFIG, "auto", "full", busy), "big");
    assert.throws(() => pickHost(CONFIG, "small", "full"), /takes step runs only/);
    // Both full: wait on the default.
    assert.equal(pickHost(CONFIG, "auto", "step", () => false), "big");
    assert.throws(() => pickHost(CONFIG, "nope", "step"), /no host nope/);
  });
});

describe("commands", () => {
  test("git runs as the mirror's owner when the login is another user", () => {
    assert.deepEqual(packOptions(CONFIG.hosts.big), []);
    assert.deepEqual(packOptions(CONFIG.hosts.small), [
      "--receive-pack=runuser -u owner -- git-receive-pack",
      "--upload-pack=runuser -u owner -- git-upload-pack",
    ]);
    assert.equal(MIRROR, "/opt/polvo/checks/mirror.git");
  });

  test("the launcher's command: the pushed commits, the scope, the host's limit, detached", () => {
    assert.equal(
      launcherCommand(CONFIG.hosts.big, { sha: SHA, base: BASE, scope: "step" }),
      `sudo -n polvo-checks --ref ${SHA} --base ${BASE} --scope step --detach`,
    );
    // full is checks.mjs's default: not passed, so a ref older than --scope still runs.
    assert.equal(
      launcherCommand(CONFIG.hosts.small, {
        sha: SHA,
        base: BASE,
        scope: "full",
        extra: ["--only", "engine"],
      }),
      `polvo-checks --ref ${SHA} --base ${BASE} --limit 50% --only engine --detach`,
    );
    assert.equal(
      launcherCommand(CONFIG.hosts.big, { sha: SHA, base: null, scope: "full", all: true, limit: "priority" }),
      `sudo -n polvo-checks --ref ${SHA} --all --limit priority --detach`,
    );
    assert.equal(quote("--vitest=--no-isolate"), "--vitest=--no-isolate");
    assert.equal(quote("a b'c"), "'a b'\\''c'");
  });

  test("the run id from the launcher's answer; a ref's checks.mjs that knows --scope", () => {
    assert.equal(
      startedRun("checks started in the background: run 20261126-023426-1951365, unit polvo-checks-20261126-023426-1951365, limit …"),
      "20261126-023426-1951365",
    );
    assert.equal(startedRun("unit polvo-checks-20261126-023426-42, limit"), "20261126-023426-42");
    assert.equal(startedRun("polvo-checks: run it as root"), null);
    assert.ok(knowsScope('      scope: { type: "string", default: "full" },'));
    assert.ok(!knowsScope('      backends: { type: "string", default: "pg,sqlite" },'));
  });
});
