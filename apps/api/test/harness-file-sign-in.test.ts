// A file sign-in over HTTP (`/api/plugins/:id/sign-in`, `/sign-out`), as Codex's and Antigravity's:
// the recipe has no secret slot, the CLI prints a link and a one-time code and writes a login
// file, which the engine keeps in the space's state folder; the page reads `signedIn` and removes
// it with `/sign-out`. The recipe here is a small one over a fake CLI (as the test plugin `echo`).
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createHarnessLogin } from "@polvo/engine";
import type { FileLoginRecipe } from "@polvo/engine";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { harnessSignInSchema } from "@polvo/shared";
import type { HarnessSignInDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const CODE = "ABCD-12345";
const LINK = "https://signin.example/device";
const STORE = "echo/login/login.json";
/** Prints the link and the code, then (as the owner would have typed it on the page) writes the file. */
const FAKE_CLI = `
const fs = require("node:fs");
const path = require("node:path");
process.stdout.write("LINK ${LINK}\\nCODE ${CODE}\\n");
setTimeout(() => {
  const dir = path.join(process.env.HOME, "cli");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "login.json"), '{"login":"kept"}');
  process.exit(0);
}, Number(process.env.FAKE_WAIT_MS));
`;

describe.skipIf(!reachable)("harness file sign-in routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let scratch: string;
  let cli: string;
  const log = createMemoryLogger();

  const url = (rest = "", id = "echo") => `/api/plugins/${id}/sign-${rest}`;
  const get = () => w.call("GET", url("in"), { cookie, space });
  const dest = () => path.join(scratch, "state", space, STORE);
  const recipe = (waitMs: number): FileLoginRecipe => ({
    kind: "file",
    id: "echo",
    name: "Echo",
    hosts: ["signin.example"],
    file: "cli/login.json",
    store: STORE,
    command: ({ bin, home }) => ({ bin: process.execPath, args: [bin], env: { HOME: home, FAKE_WAIT_MS: String(waitMs) } }),
    reader() {
      let text = "";
      return {
        push(chunk) {
          text += chunk;
          const code = /^CODE (\S+)$/m.exec(text);
          return {
            link: code ? { url: LINK, state: "" } : null,
            awaitingCode: false,
            token: null,
            code: code ? code[1]! : null,
            failure: null,
          };
        },
      };
    },
  });
  const useLogin = (waitMs: number) => {
    w.deps.harnessLogin = createHarnessLogin({
      recipes: [recipe(waitMs)],
      unavailable: null,
      loginAs: null,
      homeRoot: path.join(scratch, "homes"),
      binPath: () => cli,
      egress: null,
      log,
      pollMs: 50,
      spaceState: (spaceId) => Promise.resolve({ dir: path.join(scratch, "state", spaceId), runAs: null }),
    });
    w.deps.harnessLoginSlots = { echo: null };
  };

  beforeAll(async () => {
    w = await startWorld();
    ({ cookie, spaceId: space } = await w.setup());
    scratch = mkdtempSync(path.join(tmpdir(), "polvo-file-signin-route-"));
    cli = path.join(scratch, "fake-cli.cjs");
    writeFileSync(cli, FAKE_CLI);
    chmodSync(cli, 0o755);
  });
  afterAll(async () => {
    await w?.deps.harnessLogin?.close();
    await w?.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  it("no slot: the link and the one-time code are shown, nothing is pasted, the file is kept, then removed", async () => {
    useLogin(1500);
    const before = harnessSignInSchema.parse((await get()).json());
    expect(before).toMatchObject({ pluginId: "echo", available: true, slot: null, signedIn: false, session: null });

    const started = await w.call("POST", url("in"), { cookie, space });
    expect(started.statusCode).toBe(200);
    const waiting = await until(async () => {
      const s = (await get()).json<HarnessSignInDto>();
      return s.session?.state === "waiting" ? s : null;
    }, "the link and the code");
    expect(waiting.session).toMatchObject({ url: LINK, code: CODE, paste: false });
    // A device code sign-in takes no pasted code.
    const pasted = await w.call("POST", url("in/code"), { cookie, space, body: { sessionId: waiting.session!.id, code: "anything" } });
    expect(pasted.statusCode).toBeGreaterThanOrEqual(400);

    const done = await until(async () => {
      const s = (await get()).json<HarnessSignInDto>();
      return s.session?.state === "signed_in" ? s : null;
    }, "the sign-in");
    expect(harnessSignInSchema.parse(done)).toMatchObject({ signedIn: true, session: { url: null, code: null, error: null } });
    expect(existsSync(dest())).toBe(true);
    // Neither the code nor the file's content is answered after the end, or logged.
    expect(JSON.stringify(done)).not.toContain(CODE);
    expect(JSON.stringify(log.entries)).not.toContain(CODE);
    expect(JSON.stringify(log.entries)).not.toContain("kept");

    const out = await w.call("POST", url("out"), { cookie, space });
    expect(out.statusCode).toBe(200);
    expect(harnessSignInSchema.parse(out.json())).toMatchObject({ slot: null, signedIn: false });
    expect(existsSync(dest())).toBe(false);
    // Again, with nothing kept: the same answer.
    expect((await w.call("POST", url("out"), { cookie, space })).json<HarnessSignInDto>().signedIn).toBe(false);
  });

  it("sign-out is 404 for a plugin that keeps no login file, and for one with no sign-in", async () => {
    useLogin(50);
    expect((await w.call("POST", url("out", "slack"), { cookie, space })).statusCode).toBe(404);
    w.deps.harnessLogin = undefined;
    expect((await w.call("POST", url("out"), { cookie, space })).statusCode).toBe(404);
  });
});
