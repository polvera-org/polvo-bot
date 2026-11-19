// node --test scripts/dev-stack-secrets.test.mjs
// The masks the development stack puts over the checkout, and the check that fails when a run
// user could still read a secret through the mount (dev-stack-secrets.mjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { checkSecrets, findMasks, isSecretName, maskOverride } from "./dev-stack-secrets.mjs";

const tmp = mkdtempSync(path.join(tmpdir(), "dev-stack-secrets-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A checkout with one of each kind of entry. */
function checkout(name) {
  const root = path.join(tmp, name);
  const put = (rel, body = "x") => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  put("apps/api/.env", "BETTER_AUTH_SECRET=abc\n");
  put("apps/api/.env.example", "BETTER_AUTH_SECRET=\n");
  put("apps/web/.env.local", "VITE_X=1\n");
  put("deploy/workspace/polvo.env", "CREDENTIALS_MASTER_KEY=abc\n");
  put("deploy/workspace/env.example", "# template\n");
  put(".npmrc", "engine-strict=true\n");
  put("certs/server.key", "key");
  put("apps/api/dist/main.js", "export {};\n");
  put(".git/config", "[core]\n");
  put(".claude/worktrees/w1/apps/api/.env", "SECRET=1\n");
  put(".dev/api.log", "{}\n");
  put("node_modules/some-pkg/.env", "fixture");
  put("packages/x/README.md", "readme");
  return root;
}

test("secret names follow .dockerignore and leave templates visible", () => {
  for (const n of [
    ".env",
    ".env.local",
    "polvo.env",
    "postgres.env",
    ".envrc",
    ".npmrc",
    ".netrc",
    ".pgpass",
    ".git-credentials",
    "auth.json",
    "a.pem",
    "a.key",
    "a.p12",
    "id_rsa",
    "id_ed25519.pub",
  ])
    assert.equal(isSecretName(n), true, n);
  for (const n of [
    ".env.example",
    "env.example",
    "postgres.env.example",
    "main.js",
    "environment.ts",
    "keys.ts",
    "README.md",
  ])
    assert.equal(isSecretName(n), false, n);
});

test("findMasks lists secret files and state folders, and skips node_modules", () => {
  const m = findMasks(checkout("find"));
  assert.deepEqual(m.files, [
    ".npmrc",
    "apps/api/.env",
    "apps/web/.env.local",
    "certs/server.key",
    "deploy/workspace/polvo.env",
  ]);
  assert.deepEqual(m.dirs, [".claude", ".dev", ".git"]);
});

test("maskOverride covers each file with the empty file and each folder with a closed tmpfs", () => {
  const yaml = maskOverride(
    { files: ["apps/api/.env"], dirs: [".git"] },
    { target: "/opt/polvo/current", emptyFile: "/s/empty" },
  );
  const vols = JSON.parse(yaml).services.workspace.volumes;
  assert.deepEqual(vols[0], {
    type: "bind",
    source: "/s/empty",
    target: "/opt/polvo/current/apps/api/.env",
    read_only: true,
    bind: { create_host_path: false },
  });
  assert.deepEqual(vols[1], {
    type: "tmpfs",
    target: "/opt/polvo/current/.git",
    read_only: true,
    tmpfs: { size: 4096, mode: 0o700 },
  });
});

test("checkSecrets fails for every readable secret and listable state folder", () => {
  const problems = checkSecrets(checkout("open"));
  assert.deepEqual(
    problems.map((p) => p.split(" ")[0]),
    [
      ".claude/",
      ".dev/",
      ".git/",
      ".npmrc",
      "apps/api/.env",
      "apps/web/.env.local",
      "certs/server.key",
      "deploy/workspace/polvo.env",
    ].sort(),
  );
  // Never the secret itself, only its size.
  assert.ok(problems.every((p) => !p.includes("abc")));
});

test("checkSecrets passes once each secret reads empty and each state folder is empty", () => {
  const root = checkout("masked");
  const m = findMasks(root);
  for (const f of m.files) writeFileSync(path.join(root, f), "");
  for (const d of m.dirs) {
    rmSync(path.join(root, d), { recursive: true });
    mkdirSync(path.join(root, d));
  }
  assert.deepEqual(checkSecrets(root), []);
});
