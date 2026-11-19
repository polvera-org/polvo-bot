// A stand-in for `script` running `claude setup-token`, for the sign-in tests: a node program
// that writes the Claude plugin's recorded screens (`setup-token-*.ansi`, fake PKCE values) and
// reads the code the way the CLI does, character by character until Enter. The right code gets the
// success screen with the fake token and an exit half a second later, as the CLI does; another
// gets Claude's refusal screen. It records the arguments and the env names it was given.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/plugins/claude/test/fixtures",
);

export const FAKE_SIGNIN_STATE = "FAKEstateFAKEstateFAKEstateFAKEstateFAKE000";
export const FAKE_SIGNIN_CODE = `FAKEcodeFAKEcode1234#${FAKE_SIGNIN_STATE}`;
export const FAKE_SIGNIN_TOKEN = `sk-ant-oat01-${"FAKEtokenFAKEtoken-_".repeat(5).slice(0, 93)}AA`;
export const FAKE_SIGNIN_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=FAKEchallengeFAKEchallengeFAKEchallenge0000&code_challenge_method=S256&state=" +
  FAKE_SIGNIN_STATE;

export interface FakeSetupToken {
  /** The fake `script`. */
  script: string;
  /** A file that passes for the installed CLI (the session checks it exists and runs). */
  cli: string;
  /** What the fake was started with: `{ args, env: [names], setupBin }`, once it ran. */
  calls(): { args: string[]; env: string[]; setupBin: string }[];
}

export function fakeSetupToken(): FakeSetupToken {
  const dir = mkdtempSync(path.join(tmpdir(), "polvo-fake-setup-token-"));
  const wide = readFileSync(path.join(FIXTURES, "setup-token-link-wide.ansi"));
  const success = readFileSync(path.join(FIXTURES, "setup-token-success.ansi"));
  const refused = readFileSync(path.join(FIXTURES, "setup-token-refused.ansi"));
  const invalid = readFileSync(path.join(FIXTURES, "setup-token-invalid-code.ansi"));
  // The success screen starts with the link screen; the rest is what follows the code.
  if (!success.subarray(0, wide.length).equals(wide)) throw new Error("fixtures out of step");
  writeFileSync(path.join(dir, "link.ansi"), wide);
  writeFileSync(path.join(dir, "after-ok.ansi"), success.subarray(wide.length));
  // Both refusals share the link screen of the invalid-code capture; the rest is the refusal.
  const linkOfInvalid = invalid.indexOf(Buffer.from("prompted"));
  writeFileSync(
    path.join(dir, "after-refused.ansi"),
    refused.subarray(linkOfInvalid + "prompted".length),
  );
  const calls = path.join(dir, "calls.jsonl");
  const script = path.join(dir, "script");
  writeFileSync(
    script,
    `#!${process.execPath}
const fs = require("node:fs");
const dir = ${JSON.stringify(dir)};
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env).sort(), setupBin: process.env.POLVO_SETUP_BIN || "" }) + "\\n");
fs.writeFileSync(process.env.HOME + "/.claude.json", "{}");
process.stdout.write(fs.readFileSync(dir + "/link.ansi"));
const keep = setInterval(() => {}, 1000);
let typed = "";
process.stdin.on("data", (b) => {
  for (const ch of b.toString("utf8")) {
    if (ch !== "\\r") { typed += ch; continue; }
    if (typed === ${JSON.stringify(FAKE_SIGNIN_CODE)}) {
      process.stdout.write(fs.readFileSync(dir + "/after-ok.ansi"));
      setTimeout(() => { clearInterval(keep); process.exit(0); }, 500);
    } else process.stdout.write(fs.readFileSync(dir + "/after-refused.ansi"));
    typed = "";
  }
});
`,
  );
  chmodSync(script, 0o755);
  const cli = path.join(dir, "claude");
  writeFileSync(cli, "#!/bin/sh\nexit 0\n");
  chmodSync(cli, 0o755);
  return {
    script,
    cli,
    calls: () => {
      try {
        return readFileSync(calls, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { args: string[]; env: string[]; setupBin: string });
      } catch {
        return [];
      }
    },
  };
}
