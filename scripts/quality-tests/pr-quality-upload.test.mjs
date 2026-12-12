import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("../pr-quality-judge.mjs", import.meta.url));

test("the CLI uploads only authoritative static results and never enters the judge", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "polvo-quality-upload-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args,
  ], { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "base");
  const baseSha = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-qm", "change");
  const mergeSha = git("rev-parse", "HEAD");

  const gh = path.join(cwd, "gh");
  writeFileSync(gh, `#!/usr/bin/env node
const pull = JSON.parse(process.env.FIXTURE_PULL);
const commit = JSON.parse(process.env.FIXTURE_COMMIT);
if (process.argv[3] === "repos/acme/app/pulls/1") console.log(JSON.stringify(pull));
else if (process.argv[3].split("?")[0] === "repos/acme/app/commits/" + commit.sha) console.log(JSON.stringify(commit));
else if (process.argv[3].startsWith("repos/acme/app/compare/")) console.log(JSON.stringify({files: [], commits: []}));
else process.exit(5);
`, { mode: 0o755 });
  const capture = path.join(cwd, "capture.mjs");
  writeFileSync(capture, `import { writeFileSync } from "node:fs";
globalThis.fetch = async (url, options) => {
  if (String(url) !== "https://fixture.invalid/api/quality/prs/acme/app/1/static") throw Error("unexpected fetch");
  writeFileSync(process.env.FIXTURE_WIRE, options.body);
  return new Response(null, { status: 200 });
};
`);

  let counter = 0;
  function run({ merged = true, commits, parents = [baseSha], args = [], calibration = false } = {}) {
    const wire = path.join(cwd, `wire-${++counter}`);
    const command = calibration
      ? ["--input-type=module", "-e", `
          import { loadQualityInput } from ${JSON.stringify(pathToFileURL(cli).href)};
          console.log(JSON.stringify(loadQualityInput({
            repo: "acme/app", pr: 1, base: ${JSON.stringify(baseSha)}, head: ${JSON.stringify(mergeSha)},
          })));
        `]
      : ["--import", capture, cli, "--repo", "acme/app", "--pr", "1",
        "--upload", "https://fixture.invalid", "--space", "fixture", "--cwd", cwd,
        "--temperature", "invalid-if-judge-runs", ...args];
    const result = spawnSync(process.execPath, command, {
      cwd, encoding: "utf8", env: {
        PATH: `${cwd}:${path.dirname(process.execPath)}:${process.env.PATH ?? ""}`,
        POLVO_QUALITY_API_COOKIE: "fixture",
        FIXTURE_WIRE: wire,
        FIXTURE_PULL: JSON.stringify({
          merged, state: "closed", number: 1, commits, merge_commit_sha: mergeSha, body: "", head: { ref: "fixture" },
          base: { repo: { full_name: "acme/app" } },
        }),
        FIXTURE_COMMIT: JSON.stringify({ sha: mergeSha, parents: parents.map((sha) => ({ sha })), commit: {} }),
      },
    });
    return { result, wire };
  }

  for (const repoCase of [{ commits: 1 }, { commits: 3, parents: [baseSha, "c".repeat(40)] }]) {
    const { result, wire } = run(repoCase);
    assert.equal(result.status, 0, result.stderr);
    const { staticDelta } = JSON.parse(result.stdout);
    assert.deepEqual(JSON.parse(readFileSync(wire, "utf8")), { baseSha, mergeSha, staticDelta });
  }
  for (const [repoCase, message] of [
    [{ commits: 2 }, /verify the merge baseline/i],
    [{}, /verify the merge baseline/i],
    [{ commits: 1, merged: false }, /requires a merged pull request/i],
    [{ commits: 1, args: ["--base", baseSha, "--head", mergeSha] }, /does not accept --base or --head/i],
    [{ commits: 1, args: ["--upload", ""] }, /invalid url/i],
  ]) {
    const { result, wire } = run(repoCase);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.throws(() => readFileSync(wire), { code: "ENOENT" });
  }
  const offline = run({ merged: false, commits: 3, calibration: true });
  assert.equal(offline.result.status, 0, offline.result.stderr);
  const snapshot = JSON.parse(offline.result.stdout);
  assert.equal(snapshot.baseSha, baseSha);
  assert.equal(snapshot.mergeSha, mergeSha);
  assert.throws(() => readFileSync(offline.wire), { code: "ENOENT" });
});
