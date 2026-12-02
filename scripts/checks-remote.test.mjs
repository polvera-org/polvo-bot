// node --test scripts/checks-remote.test.mjs
// checks-remote.mjs: the hosts file, the host it picks, and the commands it sends. No ssh here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import {
  ISOLATION,
  ISOLATION_RUNNER,
  ISOLATION_START,
  MIRROR,
  RUNS,
  isolationCommand,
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
    hosts: {
      big: { ssh: "user@big.example", sudo: true },
      small: { ssh: "root@small.example", runAs: "owner", limit: "50%" },
    },
  }),
);
const SHA = "a".repeat(40);
const BASE = "b".repeat(40);

describe("hosts", () => {
  test("a hosts file names an ssh destination per host, and only plain user names", () => {
    assert.throws(() => readHosts('{"hosts":{"x":{"ssh":"a b"}}}'), /user@host/);
    assert.throws(() => readHosts('{"hosts":{"x":{"ssh":"a@b","runAs":"Root;"}}}'), /runAs/);
    assert.throws(() => readHosts('{"default":"y","hosts":{"x":{"ssh":"a@b"}}}'), /not listed/);
    assert.throws(
      () => readHosts('{"hosts":{"x":{"ssh":"a@b","isolationSubnet":"10.0.0.0/16"}}}'),
      /isolationSubnet/,
    );
    assert.equal(
      readHosts('{"hosts":{"x":{"ssh":"a@b","isolationSubnet":"172.31.48.0/24"}}}').hosts.x.isolationSubnet,
      "172.31.48.0/24",
    );
  });

  test("the default host, or the one named by hand", () => {
    assert.equal(pickHost(CONFIG, undefined), "big");
    assert.equal(pickHost(CONFIG, "small"), "small");
    assert.throws(() => pickHost(CONFIG, "nope"), /no host nope/);
  });
});

describe("commands", () => {
  test("git runs as the mirror's owner when the login is another user", () => {
    assert.deepEqual(packOptions(CONFIG.hosts.big), []);
    assert.deepEqual(packOptions(CONFIG.hosts.small), [
      "--receive-pack=runuser -u owner -- git-receive-pack",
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

describe("isolation", () => {
  const hosts = readHosts(
    JSON.stringify({
      hosts: {
        box: { ssh: "user@box.example", sudo: true, isolationSubnet: "172.31.48.0/24" },
        root: { ssh: "root@root.example" },
      },
    }),
  );

  test("the start command: sudo or not, the full commit, the host's subnet, the runner", () => {
    const box = isolationCommand(hosts.hosts.box, SHA);
    assert.ok(box.startsWith("bash -c 'set -eu\n"));
    assert.ok(box.includes(` polvo-isolation-start 1 ${SHA} 172.31.48.0/24 'set -u\n`), box.slice(-200));
    // A root login: no sudo, and an empty subnet keeps the script's default.
    assert.ok(isolationCommand(hosts.hosts.root, SHA).includes(` polvo-isolation-start '' ${SHA} '' `));
    assert.throws(() => isolationCommand(hosts.hosts.box, "HEAD"), /not a full commit id/);
    assert.throws(() => isolationCommand(hosts.hosts.box, `${SHA};rm`), /not a full commit id/);
  });

  test("both scripts parse, and the run's id is read like a check's", () => {
    for (const script of [ISOLATION_START, ISOLATION_RUNNER]) {
      const r = spawnSync("bash", ["-n", "-c", script], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    }
    assert.equal(
      startedRun("isolation started: run 20261126-071500-4242, unit polvo-isolation-20261126-071500-4242"),
      "20261126-071500-4242",
    );
  });

  test("a run: its own unit in the checks' slice, the runs folder, one at a time, exit-code last", () => {
    assert.match(ISOLATION_START, /systemd-run --unit="polvo-isolation-\$id" --uid="\$user"/);
    assert.match(ISOLATION_START, /--slice=polvo_checks\.slice/);
    // The runner runs from a file of the login's: systemd expands a unit's command line.
    assert.ok(ISOLATION_START.includes(`runner=${ISOLATION}/run-$id.sh`));
    assert.match(ISOLATION_START, /\/bin\/bash "\$runner" "\$2" "\$dir" "\$3"\n/);
    assert.match(ISOLATION_RUNNER, /ip -4 -o route show match "\$\{sub%\.0\/24\}\.1"\) \|\| fail/);
    assert.ok(ISOLATION_START.includes(`dir=${RUNS}/$id`));
    // The checks user owns the folder (its checks.mjs prunes old runs); the login's group writes.
    assert.ok(ISOLATION_START.includes(`-o "$(stat -c %U ${RUNS})" -g "$group" -m 2775 "$dir"`));
    assert.ok(ISOLATION_RUNNER.includes(`exec 9>${ISOLATION}/lock`));
    assert.match(ISOLATION_RUNNER, /flock -n 9 \|\| \{[^}]*flock 9; \}/);
    assert.ok(ISOLATION_RUNNER.includes(`git clone --quiet ${MIRROR} "$repo"`));
    assert.ok(ISOLATION_RUNNER.indexOf('>"$dir/summary.txt"') < ISOLATION_RUNNER.indexOf('>"$dir/exit-code"'));
    assert.match(ISOLATION_RUNNER, /export POLVO_ISOLATION_SUBNET=\$subnet/);
    assert.ok(ISOLATION_RUNNER.includes(String.raw`sed 's/\x1b\[[0-9;]*m//g' "$dir/output.txt" |`));
    assert.match(ISOLATION_RUNNER, /node scripts\/test-isolation\.mjs\nfinish \$\?/);
  });
});
