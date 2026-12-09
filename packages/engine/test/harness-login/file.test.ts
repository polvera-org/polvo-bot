// File sign-ins (`kind: "file"`, Codex and Antigravity) over a fake CLI: a node script that prints
// a link and a one-time code (or waits for a pasted code) and then writes a login file in its
// HOME, as `codex login --device-auth` and `agy acp --login` do. The session must show the link and
// code, notice the file, move it into the space's state folder (0600) and call `stored`; the HOME
// goes with the sign-in. The login content is fake. Nothing runs as another uid (`loginAs: null`).
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { createFakeLauncher, createMemoryLogger } from "@polvo/kernel/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { storeLoginFile } from "../../src/harness-login/file.js";
import {
  createHarnessLogin,
  type FileLoginRecipe,
  type HarnessLogin,
  type HarnessLoginOptions,
  type LoginOwner,
  type LoginView,
} from "../../src/harness-login/index.js";

const STATE = "FAKEstate456";
const CODE = "WXYZ-12345";
const GOOD = `pastecode#${STATE}`;
const CONTENT = "FAKE-LOGIN-CONTENT";

const FAKE_CLI = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const mode = process.env.FAKE_MODE || "device";
const keep = setInterval(() => {}, 1000);
const write = () => {
  fs.mkdirSync(path.join(process.env.HOME, "cli"), { recursive: true });
  fs.writeFileSync(path.join(process.env.HOME, "cli", "login.json"), "${CONTENT}", { mode: 0o600 });
};
const done = () => { write(); setTimeout(() => { clearInterval(keep); process.exit(0); }, 100); };
if (mode === "paste") {
  process.stdout.write("LINK https://signin.example/auth?state=${STATE}\nPROMPT\n");
  let typed = "";
  process.stdin.on("data", (b) => {
    for (const ch of b.toString("utf8")) {
      if (ch !== "\n") { typed += ch; continue; }
      if (typed === "${GOOD}") done(); else process.stdout.write("ERROR refused\n");
      typed = "";
    }
  });
} else {
  process.stdout.write("LINK https://signin.example/device\nCODE ${CODE}\n");
  if (mode === "device") setTimeout(done, 300);
  if (mode === "exit-no-file") setTimeout(() => process.exit(0), 200);
}
`;

const STORE = "filecli/login/login.json";

function fileRecipe(paste: boolean, env: Record<string, string> = {}, over: Partial<FileLoginRecipe> = {}): FileLoginRecipe {
  return {
    kind: "file",
    id: "filecli",
    name: "File CLI",
    hosts: ["signin.example"],
    file: "cli/login.json",
    store: STORE,
    command: ({ bin, home, proxyUrl }) => ({
      bin: process.execPath,
      args: [bin],
      env: { HOME: home, FAKE_MODE: paste ? "paste" : "device", ...(proxyUrl ? { HTTPS_PROXY: proxyUrl } : {}), ...env },
    }),
    reader() {
      let text = "";
      return {
        push(chunk): LoginView {
          text += chunk;
          const link = /^LINK (https:\/\/signin\.example\/\S+?)(?:\?state=(\w+))?$/m.exec(text);
          const code = /^CODE (\S+)$/m.exec(text);
          return {
            link: link && (paste || code) ? { url: link[0].slice(5), state: link[2] ?? "" } : null,
            awaitingCode: /^PROMPT$/m.test(text),
            token: null,
            code: code ? code[1]! : null,
            failure: /^ERROR/m.test(text) ? "The file CLI refused that code." : null,
          };
        },
      };
    },
    ...(paste
      ? {
          checkCode: (raw: string, state: string) =>
            raw.trim().endsWith(`#${state}`) ? { ok: true as const, code: raw.trim() } : { ok: false as const, message: "Not this sign-in's code." },
          keystrokes: (code: string) => [code, "\n"],
        }
      : {}),
    ...over,
  };
}

const OWNER: LoginOwner = { spaceId: "space-a", userId: "user-a" };

async function until(ok: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await delay(20);
  }
}

describe("file sign-ins", () => {
  let scratch: string;
  let cli: string;
  let homeRoot: string;
  let stateRoot: string;
  let login: HarnessLogin | null = null;
  let log = createMemoryLogger();

  const stateDir = (spaceId: string) => path.join(stateRoot, spaceId);
  function make(recipe: FileLoginRecipe, over: Partial<HarnessLoginOptions> = {}): HarnessLogin {
    log = createMemoryLogger();
    login = createHarnessLogin({
      recipes: [recipe],
      unavailable: null,
      loginAs: null,
      homeRoot,
      binPath: () => cli,
      egress: null,
      log,
      pollMs: 50,
      spaceState: (spaceId) => Promise.resolve({ dir: stateDir(spaceId), runAs: null }),
      ...over,
    });
    return login;
  }
  const waiting = async (l: HarnessLogin) => {
    await until(async () => (await l.status("filecli", OWNER))!.session?.state === "waiting");
    return (await l.status("filecli", OWNER))!.session!;
  };

  beforeAll(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "polvo-file-login-test-"));
    cli = path.join(scratch, "fake-cli.cjs");
    writeFileSync(cli, FAKE_CLI);
    chmodSync(cli, 0o755);
    homeRoot = path.join(scratch, "homes");
    stateRoot = path.join(scratch, "state");
    mkdirSync(stateRoot);
  });
  afterEach(async () => {
    await login?.close();
    login = null;
    rmSync(stateRoot, { recursive: true, force: true });
    mkdirSync(stateRoot);
  });
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it("device code: link and code shown, no paste; the login file lands in the space's state, 0600", async () => {
    const l = make(fileRecipe(false));
    let saves = 0;
    let checks = 0;
    await l.start("filecli", OWNER, () => Promise.resolve(void saves++), () => Promise.resolve(void checks++));
    const s = await waiting(l);
    expect(s).toMatchObject({ url: "https://signin.example/device", code: CODE, paste: false });
    expect(await l.submit("filecli", OWNER, s.id, "anything").catch((e: unknown) => e)).toMatchObject({ code: "not_waiting" });
    await l.settled("filecli");
    expect((await l.status("filecli", OWNER))!.session).toMatchObject({ state: "signed_in", url: null, code: null, error: null });
    const dest = path.join(stateDir(OWNER.spaceId), STORE);
    expect(readFileSync(dest, "utf8")).toBe(CONTENT);
    expect(statSync(dest).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(dest)).mode & 0o7777).toBe(0o2750);
    expect(existsSync(`${dest}.new`)).toBe(false);
    expect(saves).toBe(0);
    expect(checks).toBe(1);
    expect(readdirSync(homeRoot)).toEqual([]);
    expect(await l.signedIn("filecli", OWNER.spaceId)).toBe(true);
    expect(await l.signedIn("filecli", "space-other")).toBe(false);
    const logged = JSON.stringify(log.entries);
    for (const secret of [CODE, CONTENT]) expect(logged).not.toContain(secret);
  });

  it("pasted code: waits for it, checks it, and finishes when the file appears", async () => {
    const l = make(fileRecipe(true));
    await l.start("filecli", OWNER, () => Promise.resolve());
    const s = await waiting(l);
    expect(s).toMatchObject({ url: `https://signin.example/auth?state=${STATE}`, code: null, paste: true });
    expect(await l.submit("filecli", OWNER, s.id, "other#nope").catch((e: unknown) => e)).toMatchObject({ code: "bad_code" });
    await l.submit("filecli", OWNER, s.id, GOOD);
    await l.settled("filecli");
    expect((await l.status("filecli", OWNER))!.session!.state).toBe("signed_in");
    expect(readFileSync(path.join(stateDir(OWNER.spaceId), STORE), "utf8")).toBe(CONTENT);
    expect(JSON.stringify(log.entries)).not.toContain(GOOD);
  });

  it("sign out removes the stored file and nothing else; twice, or with none, is fine", async () => {
    const l = make(fileRecipe(false));
    expect(await l.signOut("filecli", OWNER.spaceId)).toBe(false);
    await l.start("filecli", OWNER, () => Promise.resolve());
    await l.settled("filecli");
    const dest = path.join(stateDir(OWNER.spaceId), STORE);
    expect(existsSync(dest)).toBe(true);
    expect(await l.signOut("filecli", "space-other")).toBe(false);
    expect(existsSync(dest)).toBe(true);
    expect(await l.signOut("filecli", OWNER.spaceId)).toBe(true);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(path.dirname(dest))).toBe(true);
    expect(await l.signedIn("filecli", OWNER.spaceId)).toBe(false);
    expect(await l.signOut("filecli", OWNER.spaceId)).toBe(false);
    expect(await l.signOut("nope", OWNER.spaceId)).toBeNull();
  });

  it("sign out also empties the recipe's state folders as the run user, then removes them (review M3)", async () => {
    const runAs = { uid: 4242, gid: 4242 };
    const calls: { bin: string; args: string[]; runAs: unknown }[] = [];
    const exec: NonNullable<NonNullable<HarnessLoginOptions["ops"]>["exec"]> = (bin, args, opts) => {
      calls.push({ bin, args, runAs: opts.runAs ?? null });
      const dir = args[1]!;
      if (existsSync(dir)) for (const e of readdirSync(dir)) rmSync(path.join(dir, e), { recursive: true, force: true });
      return Promise.resolve({ ok: true, code: 0, stdout: "", stderr: "", error: null });
    };
    const l = make(fileRecipe(false, {}, { signOutRemoves: ["filecli/home"] }), {
      spaceState: (spaceId) => Promise.resolve({ dir: stateDir(spaceId), runAs }),
      ops: { exec },
    });
    const home = path.join(stateDir(OWNER.spaceId), "filecli", "home");
    mkdirSync(path.join(home, "log"), { recursive: true });
    writeFileSync(path.join(home, "logs_2.sqlite"), "token-shaped");
    expect(await l.signOut("filecli", OWNER.spaceId)).toBe(false);
    const empty = ["-P", home, "-xdev", "-mindepth", "1", "-delete"];
    expect(calls).toEqual([
      { bin: "/usr/bin/find", args: empty, runAs },
      { bin: "/usr/bin/find", args: empty, runAs: null },
    ]);
    expect(existsSync(home)).toBe(false);
    expect(existsSync(path.dirname(home))).toBe(true);
    expect(() => make(fileRecipe(false, {}, { signOutRemoves: ["../other"] }))).toThrow(/outside its folder/);
  });

  it("a CLI that exits without a login file fails, and nothing is stored", async () => {
    const l = make(fileRecipe(false, { FAKE_MODE: "exit-no-file" }));
    let checks = 0;
    await l.start("filecli", OWNER, () => Promise.resolve(), () => Promise.resolve(void checks++));
    await l.settled("filecli");
    expect((await l.status("filecli", OWNER))!.session!.error).toMatch(/File CLI stopped before the sign-in finished/);
    expect(checks).toBe(0);
    expect(await l.signedIn("filecli", OWNER.spaceId)).toBe(false);
    expect(readdirSync(homeRoot)).toEqual([]);
  });

  it("not offered without a state folder; a recipe naming a file outside its folder is refused", async () => {
    const l = make(fileRecipe(false), { spaceState: undefined });
    expect(await l.start("filecli", OWNER, () => Promise.resolve()).catch((e: unknown) => e)).toMatchObject({ code: "unavailable" });
    expect(await l.signedIn("filecli", OWNER.spaceId)).toBeNull();
    for (const bad of [{ store: "../escape" }, { file: "/etc/passwd" }, { store: "a/../../b" }])
      expect(() => make(fileRecipe(false, {}, bad))).toThrow(/outside its folder/);
  });

  it("the stored file is given to the run user; the folders stay polvo's", async () => {
    const src = path.join(scratch, "src-login");
    writeFileSync(src, CONTENT, { mode: 0o600 });
    const chowned: [string, number, number][] = [];
    const dir = stateDir("space-u");
    // The test's own uid and gid: the file is given away through its open handle, which only a
    // privileged process may do to another uid.
    const runAs = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
    await storeLoginFile({
      src,
      state: { dir, runAs },
      store: STORE,
      loginAs: null,
      chown: (p, uid, gid) => Promise.resolve(void chowned.push([p, uid, gid])),
    });
    // Folders by path (each one's parent is polvo's 2750); the file never by path (#389 review).
    expect(chowned).toEqual([
      [dir, runAs.uid, runAs.gid],
      [path.join(dir, "filecli"), runAs.uid, runAs.gid],
      [path.join(dir, "filecli", "login"), runAs.uid, runAs.gid],
    ]);
    expect(statSync(path.join(dir, STORE))).toMatchObject({ uid: runAs.uid, gid: runAs.gid });
    expect(readFileSync(path.join(dir, STORE), "utf8")).toBe(CONTENT);
    // A second sign-in replaces it.
    writeFileSync(src, "SECOND", { mode: 0o600 });
    await storeLoginFile({ src, state: { dir, runAs: null }, store: STORE, loginAs: null });
    expect(readFileSync(path.join(dir, STORE), "utf8")).toBe("SECOND");
  });

  it("a run that swaps the new file for a link mid-copy gets nothing: no chown follows it, nothing is stored", async () => {
    // Codex runs may write in `login/` (2770, #389). While polvo copies, a process of the space's
    // group unlinks `<store>.new` and plants a link to a file polvo can reach.
    const dir = stateDir("space-swap");
    const target = path.join(scratch, "host-file");
    writeFileSync(target, "HOST", { mode: 0o600 });
    const targetIno = statSync(target).ino;
    const tmp = path.join(dir, STORE) + ".new";
    const launcher = createFakeLauncher({
      exec: async (spec) => {
        await new Promise<void>((resolve) => spec.output!.write(CONTENT, () => resolve()));
        unlinkSync(tmp);
        symlinkSync(target, tmp);
        return { code: 0 };
      },
    });
    const reached: number[] = [];
    const self = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
    const err = await storeLoginFile({
      src: path.join(scratch, "nope"),
      state: { dir, runAs: self },
      store: STORE,
      loginAs: null,
      launcher,
      // Records what a chown by path lands on, following links as `fs.chown` does.
      chown: async (p) => void reached.push((await stat(p)).ino),
    }).catch((e: unknown) => e);
    expect(reached).not.toContain(targetIno);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/replaced while it was written/);
    expect(readFileSync(target, "utf8")).toBe("HOST");
    expect(existsSync(path.join(dir, STORE))).toBe(false);
    expect(() => lstatSync(tmp)).toThrow(/ENOENT/);
  });

  it("the copy is one launcher exec of cat as the sign-in user, its output into the new file", async () => {
    const src = path.join(scratch, "src-login-launcher");
    writeFileSync(src, CONTENT, { mode: 0o600 });
    const dir = stateDir("space-l");
    const launcher = createFakeLauncher();
    const loginAs = { uid: 61001, gid: 61001 };
    await storeLoginFile({ src, state: { dir, runAs: null }, store: STORE, loginAs, launcher });
    expect(launcher.spawns()).toEqual([]);
    expect(launcher.execs()).toHaveLength(1);
    const spec = launcher.execs()[0]!;
    expect(spec).toMatchObject({
      argv: ["/bin/cat", "--", src],
      env: { PATH: "/usr/bin:/bin" },
      cwd: "/",
      as: { kind: "run", runAs: loginAs },
    });
    expect(spec.output).toBeDefined();
    expect(readFileSync(path.join(dir, STORE), "utf8")).toBe(CONTENT);
    expect(existsSync(path.join(dir, STORE) + ".new")).toBe(false);
  });

  it("a copy that fails leaves nothing behind", async () => {
    const dir = stateDir("space-f");
    const launcher = createFakeLauncher({ exec: () => ({ code: 1 }) });
    await expect(
      storeLoginFile({ src: path.join(scratch, "nope"), state: { dir, runAs: null }, store: STORE, loginAs: null, launcher }),
    ).rejects.toThrow(/ended with 1/);
    expect(existsSync(path.join(dir, STORE))).toBe(false);
    expect(existsSync(path.join(dir, STORE) + ".new")).toBe(false);
  });

  it("a copy whose file could not be written (a full disk) is not kept, though cat exited 0", async () => {
    const dir = stateDir("space-w");
    const launcher = createFakeLauncher({
      // Part of the file arrived before the disk filled: the size check alone would keep it.
      exec: async (spec) => {
        await new Promise<void>((resolve) => spec.output!.write("CUT", () => resolve()));
        return { code: 0, outputError: "ENOSPC" };
      },
    });
    await expect(
      storeLoginFile({ src: path.join(scratch, "nope"), state: { dir, runAs: null }, store: STORE, loginAs: null, launcher }),
    ).rejects.toThrow(/could not be written: ENOSPC/);
    expect(existsSync(path.join(dir, STORE))).toBe(false);
    expect(existsSync(path.join(dir, STORE) + ".new")).toBe(false);
  });
});
