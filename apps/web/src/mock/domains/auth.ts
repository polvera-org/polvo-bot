import {
  setupInput,
  signInInput,
  type HarnessCheck,
  type SetupResult,
  type SetupStatus,
  type StarterAgent,
  type User,
} from "@polvo/shared";

import { OWNER } from "../fixtures";
import { marketCatalog } from "../fixtures/market";
import { conflict, HttpError, parse, route, type MockContext } from "../http";
import { T, type InstallRow, type PluginStateRow, type SpaceRow } from "../types";
import { installEntry } from "./market";
import { slugify } from "./util";

/**
 * Who is signed in, and whether this install still needs its first-run setup. Host-level: no
 * `x-space-id`. The demo starts set up and signed in as the fixture owner, whose password is not
 * checked. `POST /__mock/fresh-install` puts it back to day one; the owner made by `POST /setup`
 * then signs in with the password they chose.
 */

/* ---- tables this domain keeps for itself (created on first use) ---- */

/** The owner made by setup. Absent in the demo, where the fixture owner stands in. */
type OwnerRow = User & { id: "owner"; passwordHash: string };
const OWNER_TABLE = "authOwner";

/** What the pretend host finds, and whether it asks for a setup code. Set by fresh-install. */
type Machine = "ready" | "login" | "none" | "demo";
type MachineRow = { id: "machine"; machine: Machine; tokenRequired: boolean };
const MACHINE_TABLE = "authMachine";

/** The setup code a fresh install made with `code: true` expects. Documented in the README. */
export const MOCK_SETUP_CODE = "polvo-demo";

function install(ctx: MockContext): InstallRow {
  const table = ctx.db.table<InstallRow>(T.install);
  return table.get("install") ?? table.insert({ id: "install", setupDone: true, signedIn: true });
}

const setInstall = (ctx: MockContext, patch: Partial<InstallRow>) =>
  ctx.db.table<InstallRow>(T.install).update("install", patch);

const owner = (ctx: MockContext) => ctx.db.table<OwnerRow>(OWNER_TABLE).get("owner");
const asUser = (row: OwnerRow | undefined): User =>
  row ? { id: row.id, name: row.name, email: row.email } : OWNER;

function machine(ctx: MockContext): MachineRow {
  return (
    ctx.db.table<MachineRow>(MACHINE_TABLE).get("machine") ?? {
      id: "machine",
      machine: "demo",
      tokenRequired: false,
    }
  );
}

/**
 * Not a real password hash: the mock only needs "same password, same string" and must not keep
 * the password itself in localStorage. The real API uses BetterAuth.
 */
async function hashPassword(password: string): Promise<string> {
  const data = new TextEncoder().encode(`polvo-mock:${password}`);
  if (globalThis.crypto?.subtle) {
    const buf = await globalThis.crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  let h = 0x811c9dc5;
  for (const b of data) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16);
}

/* ---- what the pretend host finds ---- */

const CLAUDE_READY: HarnessCheck = {
  id: "claude",
  name: "Claude Code",
  installed: true,
  version: "2.4.1",
  ready: true,
  hint: null,
};
const CLAUDE_LOGIN: HarnessCheck = {
  ...CLAUDE_READY,
  ready: false,
  hint: "Open a terminal, run claude and sign in. Then check again.",
};
const CLAUDE_MISSING: HarnessCheck = {
  ...CLAUDE_READY,
  installed: false,
  version: null,
  ready: false,
  hint: "Install Claude Code on this computer and sign in once in a terminal. Then check again.",
};
const CURSOR_LOGIN: HarnessCheck = {
  id: "cursor",
  name: "Cursor CLI",
  installed: true,
  version: "1.9.0",
  ready: false,
  hint: "Run cursor-agent login in a terminal, then check again.",
};
const CURSOR_MISSING: HarnessCheck = {
  ...CURSOR_LOGIN,
  installed: false,
  version: null,
  hint: "Optional. Install the Cursor CLI if you want agents that think with Cursor.",
};

const HARNESSES: Record<Machine, HarnessCheck[]> = {
  /** The sample install: Claude Code ready, Cursor installed but signed out. */
  demo: [CLAUDE_READY, CURSOR_LOGIN],
  ready: [CLAUDE_READY, CURSOR_MISSING],
  login: [CLAUDE_LOGIN, CURSOR_MISSING],
  none: [CLAUDE_MISSING, CURSOR_MISSING],
};

/** "Check again" plays the owner fixing things: nothing found -> needs sign-in -> ready. */
const AFTER_RECHECK: Record<Machine, Machine> = {
  none: "login",
  login: "ready",
  ready: "ready",
  demo: "demo",
};

/* ---- the first teammate ---- */

const FIRST_MESSAGES: Record<string, string> = {
  "agent.researcher":
    "Hi. Find me three good sources on how small teams use AI agents, and say how sure you are about each.",
  "agent.code-reviewer":
    "Hi. What do you look for when you review a change, and what do you need from me to start?",
  "agent.support-triage":
    "Hi. Here is a question a customer might send: 'Can I change my plan mid-month?' How would you sort it and what would you reply?",
};

function starters(): StarterAgent[] {
  return marketCatalog.flatMap((e) =>
    e.template.kind === "agent"
      ? [
          {
            id: e.id,
            name: e.name,
            job: e.template.agent.job ?? e.summary,
            avatarSeed: e.template.agent.slug,
            firstMessage:
              FIRST_MESSAGES[e.id] ?? `Hi ${e.name}. What can you do for me, and what do you need?`,
          },
        ]
      : [],
  );
}

function status(ctx: MockContext): SetupStatus {
  const m = machine(ctx);
  return {
    needed: !install(ctx).setupDone,
    tokenRequired: m.tokenRequired,
    harnesses: HARNESSES[m.machine],
    starters: starters(),
  };
}

/** `{ machine?: "ready" | "login" | "none", code?: boolean }`; anything else falls back. */
function freshInstallBody(body: unknown): { machine: Exclude<Machine, "demo">; code: boolean } {
  const o = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const machine = o.machine === "login" || o.machine === "none" ? o.machine : "ready";
  return { machine, code: o.code === true };
}

export const routes = [
  route("GET", "/me", (ctx) => {
    const state = install(ctx);
    if (!state.setupDone || !state.signedIn)
      throw new HttpError("unauthenticated", "Sign in to continue");
    return { user: asUser(owner(ctx)) };
  }),

  route("GET", "/setup", (ctx): SetupStatus => {
    if (ctx.query.get("recheck") === "1") {
      const m = machine(ctx);
      ctx.db.table<MachineRow>(MACHINE_TABLE).insert({ ...m, machine: AFTER_RECHECK[m.machine] });
    }
    return status(ctx);
  }),

  route(
    "POST",
    "/setup",
    async (ctx): Promise<SetupResult> => {
      if (install(ctx).setupDone)
        throw conflict("This install is already set up. Sign in instead.");
      const v = parse(setupInput, ctx.body);
      if (machine(ctx).tokenRequired && v.setupToken?.trim() !== MOCK_SETUP_CODE)
        throw new HttpError("forbidden", "That setup code doesn't match.");
      if (v.firstAgent && !starters().some((s) => s.id === v.firstAgent))
        throw new HttpError("validation_error", "That agent isn't in the catalog.");

      const id = ctx.uuid();
      const space: SpaceRow = {
        id,
        name: v.spaceName,
        slug: slugify(v.spaceName),
        shortId: id.slice(0, 4),
        role: "owner",
        createdAt: ctx.now(),
      };
      ctx.db.table<SpaceRow>(T.spaces).insert(space);
      ctx.db.table<PluginStateRow>(T.pluginStates).insert({
        id: `${id}:claude`,
        spaceId: id,
        pluginId: "claude",
        enabled: true,
        enabledAt: ctx.now(),
        config: {},
      });
      const row: OwnerRow = {
        id: "owner",
        name: v.name,
        email: v.email.toLowerCase(),
        passwordHash: await hashPassword(v.password),
      };
      ctx.db.table<OwnerRow>(OWNER_TABLE).insert(row);

      let agentId: string | null = null;
      if (v.firstAgent) {
        const inSpace: MockContext = { ...ctx, spaceId: id, space: () => id };
        agentId = installEntry(inSpace, v.firstAgent)?.id ?? null;
      }
      setInstall(ctx, { setupDone: true, signedIn: true });
      return { user: asUser(row), spaceId: id, agentId };
    },
    201,
  ),

  route("POST", "/auth/sign-in", async (ctx) => {
    if (!install(ctx).setupDone) throw conflict("Set up this install first");
    const v = parse(signInInput, ctx.body);
    const row = owner(ctx);
    // The sample install has no stored password: any password signs the fixture owner in.
    if (row) {
      const ok =
        row.email === v.email.toLowerCase() &&
        row.passwordHash === (await hashPassword(v.password));
      if (!ok) throw new HttpError("unauthenticated", "That email and password don't match.");
    }
    setInstall(ctx, { signedIn: true });
    return { user: asUser(row) };
  }),

  route("POST", "/auth/sign-out", (ctx) => {
    install(ctx);
    setInstall(ctx, { signedIn: false });
    return undefined;
  }),

  /**
   * Mock-only: back to day one. No owner, no spaces, nothing else. `machine` picks what the
   * harness check finds (default: Claude Code ready); `code: true` makes setup ask for
   * `MOCK_SETUP_CODE`.
   */
  route("POST", "/__mock/fresh-install", (ctx) => {
    const body = freshInstallBody(ctx.body);
    freshInstall(ctx, body.machine, body.code);
    return undefined;
  }),

  // Mock-only: the sample spaces, agents and chats, set up and signed in (`?demo=1`).
  route("POST", "/__mock/sample-data", (ctx) => {
    ctx.reset();
    for (const name of [OWNER_TABLE, MACHINE_TABLE]) ctx.db.table(name).removeWhere(() => true);
    return undefined;
  }),
];

/** Empty every table and start over as a fresh install. Also what "Reset demo data" does. */
export function freshInstall(
  ctx: MockContext,
  m: Exclude<Machine, "demo"> = "ready",
  tokenRequired = false,
): void {
  ctx.reset();
  for (const name of [...Object.values(T), OWNER_TABLE, MACHINE_TABLE])
    ctx.db.table(name).removeWhere(() => true);
  ctx.db.table<InstallRow>(T.install).insert({ id: "install", setupDone: false, signedIn: false });
  ctx.db.table<MachineRow>(MACHINE_TABLE).insert({ id: "machine", machine: m, tokenRequired });
}
