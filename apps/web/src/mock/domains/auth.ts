import {
  accountDeleteInput,
  deletePhrase,
  matchesDeletePhrase,
  passwordChangeInput,
  setupInput,
  signInInput,
  spaceDeleteInput,
  syncTraits,
  traitsInInstructions,
  type DeleteResult,
  type HarnessCheck,
  type SetupResult,
  type SetupStatus,
  type StarterAgent,
  type User,
} from "@polvo/shared";

import { OWNER } from "../fixtures";
import { marketCatalog, marketLead, marketStarters } from "../fixtures/market";
import { conflict, HttpError, notFound, parse, route, type MockContext } from "../http";
import {
  T,
  type AgentRow,
  type EdgeRow,
  type InstallRow,
  type PluginStateRow,
  type SpaceRow,
} from "../types";
import type { PluginScenario } from "../fixtures/plugins";
import { installEntry } from "./market";
import { ORCH } from "./orchestration";
import { pretendProgram } from "./plugins";
import { storeMainAgent } from "./settings";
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

/**
 * What the pretend host finds, and whether it asks for a setup code. Set by fresh-install.
 * `manual`: Claude Code installed by hand and not signed in, on a machine where polvo installs and
 * signs in nothing itself (a development machine).
 */
type Machine = "ready" | "login" | "none" | "manual" | "demo";
type MachineRow = { id: "machine"; machine: Machine; tokenRequired: boolean };
const MACHINE_TABLE = "authMachine";

/** The setup code a fresh install made with `code: true` expects. Documented in the README. */
export const MOCK_SETUP_CODE = "polvo-demo";

function install(ctx: MockContext): InstallRow {
  const table = ctx.db.table<InstallRow>(T.install);
  return table.get("install") ?? table.insert({ id: "install", setupDone: true, signedIn: true });
}

/** A host-level route that needs a signed-in user and no space: 401 otherwise, as on the server. */
export function mustBeSignedIn(ctx: MockContext): void {
  const state = install(ctx);
  if (!state.setupDone || !state.signedIn)
    throw new HttpError("unauthenticated", "Sign in to continue");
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
  manual: [CLAUDE_LOGIN, CURSOR_MISSING],
};

/** What Claude Code's plugin finds in the first space, after setup: the same machine. */
const CLAUDE_AFTER_SETUP: Record<Machine, PluginScenario> = {
  demo: "ok",
  ready: "ok",
  login: "not_signed_in",
  none: "not_installed",
  manual: "by_hand",
};

/** "Check again" plays the owner fixing things: nothing found -> needs sign-in -> ready. */
const AFTER_RECHECK: Record<Machine, Machine> = {
  none: "login",
  login: "ready",
  ready: "ready",
  manual: "ready",
  demo: "demo",
};

/* ---- the first teammate ---- */

/** The catalog's starter picks (Iza, Ayan, Vero, Mila): a blurb and a first message each. */
function starters(): StarterAgent[] {
  return marketStarters.flatMap((s) => {
    const e = marketCatalog.find((x) => x.id === s.entryId);
    return e && e.template.kind === "agent"
      ? [
          {
            id: e.id,
            name: e.name,
            job: s.blurb,
            avatarSeed: e.avatarSeed ?? e.template.agent.slug,
            firstMessage: s.firstMessage,
          },
        ]
      : [];
  });
}

/** The main agent's template (`starters.json` `lead`): Ori, with its first message. */
function lead(): StarterAgent | null {
  const e = marketCatalog.find((x) => x.id === marketLead.entryId);
  return e && e.template.kind === "agent"
    ? {
        id: e.id,
        name: e.name,
        job: marketLead.blurb,
        avatarSeed: e.avatarSeed ?? e.template.agent.slug,
        firstMessage: marketLead.firstMessage,
      }
    : null;
}

function status(ctx: MockContext): SetupStatus {
  const m = machine(ctx);
  const needed = !install(ctx).setupDone;
  return {
    needed,
    tokenRequired: m.tokenRequired,
    harnesses: HARNESSES[m.machine],
    starters: starters(),
    lead: needed ? lead() : null,
  };
}

/**
 * The main agent as the owner made it: name, face, and the personality's traits written into the
 * instructions' style block the way the editor keeps them. Then a line to each team member.
 */
function shapeLead(
  ctx: MockContext,
  leadId: string,
  v: { name: string; avatarSeed: string; traits: string[] },
  teamIds: string[],
): void {
  const agents = ctx.db.table<AgentRow>(T.agents);
  const row = agents.get(leadId);
  if (!row) return;
  agents.update(leadId, {
    name: v.name,
    avatarSeed: v.avatarSeed,
    traits: v.traits,
    instructions: syncTraits(row.instructions, traitsInInstructions(row.instructions), v.traits),
    editedSinceInstall: true,
    // Setup makes the main agent a lead, as the API's `shapeLead` does; a bundle never does.
    canLead: true,
  });
  storeMainAgent(ctx, leadId);
  const edges = ctx.db.table<EdgeRow>(T.edges);
  for (const to of teamIds)
    edges.insert({
      id: ctx.uuid(),
      spaceId: row.spaceId,
      fromAgentId: leadId,
      toAgentId: to,
      createdAt: ctx.now(),
    });
}

/** The phrase, then the password: the same order and answers as the real API. */
async function confirmDelete(ctx: MockContext, confirm: string, password: string, space: SpaceRow): Promise<void> {
  if (!matchesDeletePhrase(confirm, space.name))
    throw new HttpError("validation_error", `To confirm, type ${deletePhrase(space.name)} exactly.`, {
      reason: "phrase",
    });
  const row = owner(ctx);
  if (row && row.passwordHash !== (await hashPassword(password)))
    throw new HttpError("forbidden", "That password isn't right.", { reason: "password" });
}

/** `{ machine?: "ready" | "login" | "none" | "manual", code?: boolean }`; anything else falls back. */
function freshInstallBody(body: unknown): { machine: Exclude<Machine, "demo">; code: boolean } {
  const o = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const machine =
    o.machine === "login" || o.machine === "none" || o.machine === "manual" ? o.machine : "ready";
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
      const team = [...new Set(v.team ?? (v.firstAgent ? [v.firstAgent] : []))];
      const offered = starters();
      for (const key of team)
        if (!offered.some((s) => s.id === key))
          throw new HttpError("validation_error", "That agent isn't in the catalog.");
      const leadPick = v.lead ? lead() : null;
      if (v.lead && !leadPick)
        throw new HttpError("validation_error", "This install has no main agent to set up.");
      if (v.lead) {
        const name = v.lead.name.toLowerCase();
        const clash = offered.find((s) => team.includes(s.id) && s.name.toLowerCase() === name);
        if (clash)
          throw new HttpError(
            "validation_error",
            `${clash.name} is on the team already. Give your main agent another name.`,
          );
      }

      const id = ctx.uuid();
      const space: SpaceRow = {
        id,
        name: v.spaceName,
        slug: slugify(v.spaceName),
        shortId: id.slice(0, 4),
        role: "owner",
        ...(v.timeZone ? { timeZone: v.timeZone } : {}),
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

      // The main agent goes in first: chats made at the same moment keep that order, so its chat
      // heads the list (the real API opens it last, which the newest-first list puts on top).
      const inSpace: MockContext = { ...ctx, spaceId: id, space: () => id };
      pretendProgram(inSpace, "claude", CLAUDE_AFTER_SETUP[machine(ctx).machine]);
      const leadId =
        v.lead && leadPick
          ? (installEntry(inSpace, leadPick.id, { byOwner: true })?.id ?? null)
          : null;
      const teamIds = team.flatMap(
        (key) => installEntry(inSpace, key, { byOwner: true })?.id ?? [],
      );
      if (leadId && v.lead) shapeLead(inSpace, leadId, v.lead, teamIds);
      const agentId = leadId ?? teamIds[0] ?? null;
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

  // The signed-in owner's password, as the real API changes it. The sample install has no stored
  // password, so any current password passes there once, and the new one is kept from then on:
  // a second change (or a sign-out and back) checks it, so the wrong-password answer can be seen.
  route("POST", "/account/password", async (ctx) => {
    mustBeSignedIn(ctx);
    const v = parse(passwordChangeInput, ctx.body);
    const row = owner(ctx);
    if (row && row.passwordHash !== (await hashPassword(v.currentPassword)))
      throw new HttpError("forbidden", "That password isn't right.", { reason: "password" });
    const passwordHash = await hashPassword(v.newPassword);
    const table = ctx.db.table<OwnerRow>(OWNER_TABLE);
    if (row) table.update("owner", { passwordHash });
    else table.insert({ ...OWNER, id: "owner", passwordHash });
    return undefined;
  }),

  // Hard delete of one space: the phrase and the password, as the real API checks them. The
  // sample install has no stored password, so any password passes there (as with sign-in).
  route("DELETE", "/spaces/:id", async (ctx): Promise<DeleteResult> => {
    const v = parse(spaceDeleteInput, ctx.body);
    const space = ctx.db.table<SpaceRow>(T.spaces).get(ctx.params.id ?? "");
    if (!space) throw notFound("Space");
    await confirmDelete(ctx, v.confirm, v.password, space);
    for (const name of Object.values(T))
      ctx.db.table<{ id: string; spaceId?: string }>(name).removeWhere((r) => r.spaceId === space.id);
    ctx.db.table<SpaceRow>(T.spaces).remove(space.id);
    return { leftovers: [] };
  }),

  // Hard delete of the account: everything goes, and the next visit runs first-run setup.
  route("DELETE", "/account", async (ctx): Promise<DeleteResult> => {
    const v = parse(accountDeleteInput, ctx.body);
    const space = ctx.db.table<SpaceRow>(T.spaces).get(v.spaceId);
    if (!space) throw notFound("Space");
    await confirmDelete(ctx, v.confirm, v.password, space);
    freshInstall(ctx, "ready");
    return { leftovers: [] };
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
  for (const name of [...Object.values(T), ...Object.values(ORCH), OWNER_TABLE, MACHINE_TABLE])
    ctx.db.table(name).removeWhere(() => true);
  ctx.db.table<InstallRow>(T.install).insert({ id: "install", setupDone: false, signedIn: false });
  ctx.db.table<MachineRow>(MACHINE_TABLE).insert({ id: "machine", machine: m, tokenRequired });
}
