// `pnpm --filter @polvo/plugin-github fake-github`: a fake GitHub on a fixed port for trying the
// screen by hand. Point the API at it with POLVO_GITHUB_API_BASE (and POLVO_GITHUB_GIT_BASE when
// FAKE_GITHUB_GIT_ROOT is a folder for bare repos: PR #1 of acme/app is then a real one). Pushes
// need the full token as the basic-auth password. Development only.
import { startFakeGithub } from "./fake-github.js";

const port = Number(process.env.FAKE_GITHUB_PORT ?? "5480");
const gitRoot = process.env.FAKE_GITHUB_GIT_ROOT;
const fake = await startFakeGithub({ port, ...(gitRoot ? { gitRoot } : {}) });

const bot = { id: 4242, login: "polvo-bot", avatar_url: "https://avatars.githubusercontent.com/u/4242" };
fake.state.tokens.github_pat_fake_valid_token_0001 = { user: bot, expiration: "2027-01-01 00:00:00 UTC" };
fake.state.tokens.github_pat_fake_read_only_token_01 = { user: bot, permissions: { contents: "read" } };
if (gitRoot) {
  // A real PR in a bare repository: a managed workspace can clone it and push a fix branch back.
  fake.gitPull("acme/app", {
    number: 1,
    title: "Add login",
    files: { "src/login.ts": "export function login(user: string) {\n  return `Welcom ${user}`;\n}\n" },
  });
} else {
  fake.pull("acme/app", { number: 1, sha: "1".repeat(40), title: "Add login", files: [{ filename: "src/a.ts", patch: "@@ -1,1 +1,2 @@\n a\n+b" }] });
}
fake.repo("acme/docs");

console.log(`fake GitHub on ${fake.url}${fake.gitUrl ? `, git at ${fake.gitUrl}` : ""}`);
console.log("tokens: github_pat_fake_valid_token_0001 (full), github_pat_fake_read_only_token_01 (contents read)");
