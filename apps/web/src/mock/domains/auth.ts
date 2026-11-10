import { setupInput, signInInput, type SetupStatus } from "@polvo/shared";

import { OWNER } from "../fixtures";
import { conflict, HttpError, parse, route, type MockContext } from "../http";
import { T, type InstallRow, type PluginStateRow, type SpaceRow } from "../types";
import { slugify } from "./util";

/**
 * Who is signed in, and whether this install still needs its first-run setup. Host-level: no
 * `x-space-id`. The demo starts set up and signed in; `POST /__mock/fresh-install` puts it back
 * to day one so the setup flow can be walked through.
 */

function install(ctx: MockContext): InstallRow {
  const table = ctx.db.table<InstallRow>(T.install);
  return table.get("install") ?? table.insert({ id: "install", setupDone: true, signedIn: true });
}

const setInstall = (ctx: MockContext, patch: Partial<InstallRow>) =>
  ctx.db.table<InstallRow>(T.install).update("install", patch);

/** What the host would find on this machine. The demo pretends Claude Code is ready. */
const HARNESSES: SetupStatus["harnesses"] = [
  {
    id: "claude",
    name: "Claude Code",
    installed: true,
    version: "2.4.1",
    ready: true,
    hint: null,
  },
  {
    id: "cursor",
    name: "Cursor CLI",
    installed: true,
    version: "1.9.0",
    ready: false,
    hint: "Run cursor-agent login in a terminal, then check again.",
  },
];

export const routes = [
  route("GET", "/me", (ctx) => {
    const state = install(ctx);
    if (!state.setupDone || !state.signedIn)
      throw new HttpError("unauthenticated", "Sign in to continue");
    return { user: OWNER };
  }),

  route("GET", "/setup", (ctx): SetupStatus => ({
    needed: !install(ctx).setupDone,
    tokenRequired: false,
    harnesses: HARNESSES,
  })),

  route(
    "POST",
    "/setup",
    (ctx) => {
      if (install(ctx).setupDone) throw conflict("This install is already set up");
      const v = parse(setupInput, ctx.body);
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
      setInstall(ctx, { setupDone: true, signedIn: true });
      // The demo keeps one fixed owner; the name and email typed here are not stored.
      return { user: OWNER, spaceId: id };
    },
    201,
  ),

  route("POST", "/auth/sign-in", (ctx) => {
    if (!install(ctx).setupDone) throw conflict("Set up this install first");
    parse(signInInput, ctx.body);
    setInstall(ctx, { signedIn: true });
    return { user: OWNER };
  }),

  route("POST", "/auth/sign-out", (ctx) => {
    install(ctx);
    setInstall(ctx, { signedIn: false });
    return undefined;
  }),

  // Mock-only: back to day one. No owner, no spaces, nothing else.
  route("POST", "/__mock/fresh-install", (ctx) => {
    ctx.reset();
    for (const name of Object.values(T)) ctx.db.table(name).removeWhere(() => true);
    ctx.db
      .table<InstallRow>(T.install)
      .insert({ id: "install", setupDone: false, signedIn: false });
    return undefined;
  }),
];
