// Instance and auth: health, about, me, first-run setup, sign-in and sign-out, BetterAuth's own
// surface (sign-up and change-password refused), and the space's harnesses.
import { timingSafeEqual } from "node:crypto";

import {
  claimBootstrap,
  getBootstrap,
  getUserByEmail,
  hasAnyUser,
  inAgentsTx,
  pingDatabase,
  releaseBootstrap,
  setBootstrapOwner,
  takeOverStaleBootstrap,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import {
  aboutSchema,
  capacitySchema,
  healthSchema,
  isolationReportSchema,
  meResult,
  setupInput,
  setupResult,
  setupStatusQuery,
  setupStatusSchema,
  checkDelegationLine,
  signInInput,
  syncTraits,
  traitsInInstructions,
  trustedHostsSchema,
  userSchema,
} from "@polvo/shared";
import type {
  AboutDto,
  CapacityDto,
  HarnessDto,
  IsolationReportDto,
  SetupStatus,
  StarterAgent,
  TrustedHostsDto,
} from "@polvo/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { authHeaders } from "../../auth.js";
import { DEFAULT_AUTH_RATE_LIMIT } from "../../config.js";
import { requireInstanceOwner, spaceOf, userOf } from "../../http/context.js";
import { ApiError, errorBody } from "../../http/errors.js";
import {
  ACCOUNT_FAILURE_LIMIT,
  ACCOUNT_FAILURE_WINDOW_MS,
  TOO_MANY_TRIES,
  accountLocked,
  createFailureLimiter,
  createRateLimiter,
} from "../../http/rate-limit.js";
import { liveEdges, rehashAgent } from "../../market/service.js";
import { ISOLATION_NOT_RUN } from "../../ops/isolation.js";
import { createSpace, spaceRefOf } from "../../spaces.js";

/** An unfinished claim older than this (the sign-up crashed) may be taken over. */
const STALE_CLAIM_MS = 2 * 60 * 1000;

const SIGN_IN_FAILED = "That email and password don't match.";

/** `GET /api/setup?recheck=1` probes every harness again; honoured at most this often. */
export const SETUP_RECHECK_MIN_MS = 5_000;

const accountKey = (email: string): string => email.trim().toLowerCase();

/** The email of a BetterAuth sign-in body, if it is JSON with one. */
function emailOf(body: string | undefined): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { email?: unknown };
    return typeof parsed.email === "string" && parsed.email ? parsed.email : null;
  } catch {
    // ignore: not JSON, so no email to count failures under
    return null;
  }
}

/** Copies BetterAuth's cookies onto the reply. */
function forwardCookies(res: Response, reply: FastifyReply): void {
  const cookies = res.headers.getSetCookie();
  if (cookies.length) void reply.header("set-cookie", cookies);
}

const sameSecret = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

type CatalogPick = { agent: string; blurb: string; firstMessage: string };

function asStarter(ctx: RouteContext, s: CatalogPick): StarterAgent | null {
  const a = ctx.deps.catalog.bundle.agents.find((x) => x.key === s.agent);
  return a ? { id: a.key, name: a.name, job: s.blurb, avatarSeed: a.avatarSeed, firstMessage: s.firstMessage } : null;
}

export function starterAgents(ctx: RouteContext): StarterAgent[] {
  return ctx.deps.catalog.starters.flatMap((s) => asStarter(ctx, s) ?? []);
}

/** The main agent's template, when the catalog ships one. */
export function leadAgent(ctx: RouteContext): StarterAgent | null {
  const lead = ctx.deps.catalog.lead;
  return lead ? asStarter(ctx, lead) : null;
}

/**
 * Names the main agent and gives it the face and personality chosen in setup (the traits live in
 * its instructions' style block, as the editor keeps them), and stores it as the main agent.
 */
async function shapeLead(
  space: SpaceRef,
  leadId: string,
  lead: { name: string; avatarSeed: string; traits: string[] },
): Promise<void> {
  await inAgentsTx(space, async (tx) => {
    const agent = await tx.getAgent(leadId);
    if (!agent) throw new ApiError("internal", "The main agent was not saved.");
    const instructions = syncTraits(agent.instructions, traitsInInstructions(agent.instructions), lead.traits);
    // The main agent leads children (design 13.1): the owner's own act in setup. The market
    // install above already set it for the core lead (`canLead` in its front matter); written
    // here too, so a lead installed before that keeps leading.
    await tx.updateAgent(leadId, { name: lead.name, avatarSeed: lead.avatarSeed, instructions, canLead: true });
    await rehashAgent(tx, leadId);
    // The lead setup installs is the space's main agent: routines and channels ask it.
    await tx.setMainAgent(leadId);
  });
}

/**
 * A line from the main agent to each team member, under the same rule and lock as `market.team()`
 * and `POST /team/edges`: a line that would make a loop or too long a chain is left out.
 */
async function leadLines(space: SpaceRef, leadId: string, teamIds: string[]): Promise<void> {
  await inAgentsTx(space, async (tx) => {
    await tx.lockDelegationLines();
    const current = await liveEdges(tx);
    for (const id of teamIds) {
      const line = { fromAgentId: leadId, toAgentId: id };
      if (current.some((x) => x.fromAgentId === leadId && x.toAgentId === id)) continue;
      if (checkDelegationLine(current, line)) continue;
      await tx.addDelegationEdge(leadId, id);
      current.push(line);
    }
  });
}

/** Setup is closed once an owner exists, whatever the claim row says (or if it is missing). */
async function setupNeeded(): Promise<boolean> {
  const claim = await getBootstrap();
  if (claim?.ownerUserId) return false;
  return !(await hasAnyUser());
}

export function instanceRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps, auth } = ctx;
  const none = { space: "none" } as const;

  // Sign-in and setup, per client address: `limit` tries a minute, then 429 with Retry-After.
  const limiter = createRateLimiter({ limit: deps.config.authRateLimit ?? DEFAULT_AUTH_RATE_LIMIT, windowMs: 60_000 });
  const limitTries = (bucket: "sign-in" | "setup", req: FastifyRequest, reply: FastifyReply): void => {
    const hit = limiter.hit(`${bucket} ${req.ip}`);
    if (hit.ok) return;
    void reply.header("retry-after", String(hit.retryAfterS));
    throw new ApiError("rate_limited", TOO_MANY_TRIES);
  };
  // Failed sign-ins per account, whatever the address (S-07).
  const accountFailures = createFailureLimiter({
    limit: deps.config.authRateLimit === 0 ? 0 : ACCOUNT_FAILURE_LIMIT,
    windowMs: ACCOUNT_FAILURE_WINDOW_MS,
  });
  const limitAccount = (email: string, reply: FastifyReply): void => {
    const hit = accountFailures.check(accountKey(email));
    if (hit.ok) return;
    void reply.header("retry-after", String(hit.retryAfterS));
    throw new ApiError("rate_limited", accountLocked(hit.retryAfterS));
  };
  let lastRecheck = 0;

  app.get("/health", { config: none, schema: { response: { 200: healthSchema, 503: healthSchema } } }, async (_req, reply) => {
    let ok = true;
    try {
      await pingDatabase();
    } catch {
      // ignore: answered as degraded, which is what the probe is for
      ok = false;
    }
    return reply
      .code(ok ? 200 : 503)
      .send({ status: ok ? ("ok" as const) : ("degraded" as const), version: deps.version, database: ok ? ("ok" as const) : ("unavailable" as const) });
  });

  app.get("/api/about", { config: none, schema: { response: { 200: aboutSchema } } }, (): AboutDto => ({
    version: deps.version,
    build: deps.config.build,
    isolation: deps.config.sandcrab ? "sandcrab" : deps.config.isolation === "users" ? "user" : "none",
    host: deps.hostLabel ?? "This computer",
    demo: false,
  }));

  app.get("/api/me", { config: none, schema: { response: { 200: meResult } } }, (req) => ({
    user: userOf(req),
  }));

  // Run slots of the whole process (design 8.7): any signed-in user, no space needed.
  app.get(
    "/api/instance/capacity",
    { config: none, schema: { response: { 200: capacitySchema } } },
    (req): CapacityDto => {
      userOf(req);
      return deps.engine.runs.capacity();
    },
  );

  // The boot self-test of the walls (design 9.3), as this process holds it. The owner only: it
  // names the run user's uid and which wall failed. Read-only; `polvo verify` runs it again.
  app.get(
    "/api/instance/isolation",
    { config: none, schema: { response: { 200: isolationReportSchema } } },
    async (req): Promise<IsolationReportDto> => {
      await requireInstanceOwner(req, "Only the owner can see this.");
      const report = deps.isolation?.report() ?? ISOLATION_NOT_RUN;
      return deps.sandcrab ? { ...report, sandcrab: await deps.sandcrab.status() } : report;
    },
  );

  // `POLVO_EGRESS_TRUSTED_HOSTS` (#761), read-only: it is set in the host's configuration only.
  // The owner only: it names hosts on the owner's own network.
  app.get(
    "/api/instance/trusted-hosts",
    { config: none, schema: { response: { 200: trustedHostsSchema } } },
    async (req): Promise<TrustedHostsDto> => {
      await requireInstanceOwner(req, "Only the owner can see this.");
      return { items: deps.config.egressTrusted.map(({ host, port }) => ({ host, port })) };
    },
  );

  // ── Setup (AUTH-1) ────────────────────────────────────────────────────────

  app.get(
    "/api/setup",
    { config: none, schema: { querystring: setupStatusQuery, response: { 200: setupStatusSchema } } },
    async (req): Promise<SetupStatus> => {
      const needed = await setupNeeded();
      // Probing every harness again is costly: anyone may ask, so at most once every few seconds.
      let recheck = false;
      if (needed && req.query.recheck === "1" && Date.now() - lastRecheck >= SETUP_RECHECK_MIN_MS) {
        lastRecheck = Date.now();
        recheck = true;
      }
      return {
        needed,
        tokenRequired: deps.config.setupTokenRequired,
        harnesses: needed ? await deps.harnessProbe({ recheck }) : [],
        starters: needed ? starterAgents(ctx) : [],
        lead: needed ? leadAgent(ctx) : null,
      };
    },
  );

  app.post(
    "/api/setup",
    { config: none, schema: { body: setupInput, response: { 201: setupResult } } },
    async (req, reply) => {
      limitTries("setup", req, reply);
      const input = req.body;
      if (!(await setupNeeded())) throw new ApiError("conflict", "This app is set up already. Sign in instead.");
      if (deps.config.setupTokenRequired) {
        if (!deps.config.setupToken)
          throw new ApiError("not_configured", "Set POLVO_SETUP_TOKEN on the server to finish setup.");
        if (!input.setupToken || !sameSecret(input.setupToken, deps.config.setupToken))
          throw new ApiError("forbidden", "That setup code is not right.");
      }
      // The team: the starters picked, or the one first agent an older client sends.
      const team = [...new Set(input.team ?? (input.firstAgent ? [input.firstAgent] : []))];
      const starters = starterAgents(ctx);
      for (const key of team)
        if (!starters.some((s) => s.id === key) && deps.catalog.listing(key)?.kind !== "agent")
          throw new ApiError("validation_error", "That agent is not in the catalog.");
      const leadPick = input.lead ? deps.catalog.lead : null;
      if (input.lead && !leadPick) throw new ApiError("validation_error", "This install has no main agent to set up.");
      if (input.lead) {
        // spawn finds a teammate by name: the main agent needs a name of its own.
        const name = input.lead.name.toLowerCase();
        const clash = team.map((k) => deps.catalog.listing(k)?.title ?? "").find((t) => t.toLowerCase() === name);
        if (clash) throw new ApiError("validation_error", `${clash} is on the team already. Give your main agent another name.`);
      }

      // One claimer wins. Only a claim left by a crashed attempt (no owner, older than two
      // minutes) may be taken over, atomically; a double submit of the same form loses here.
      const claimed =
        (await claimBootstrap(input.email)) ||
        (await takeOverStaleBootstrap(input.email, STALE_CLAIM_MS));
      if (!claimed) throw new ApiError("conflict", "Setup is already being finished somewhere else.");

      let res: Response;
      try {
        res = await auth.api.signUpEmail({
          body: { name: input.name, email: input.email, password: input.password },
          headers: authHeaders(req),
          asResponse: true,
        });
      } catch (err) {
        await releaseBootstrap(input.email);
        throw err;
      }
      if (!res.ok) {
        await releaseBootstrap(input.email);
        throw new ApiError("validation_error", "The owner account could not be created. Check the email and password.");
      }
      const owner = await getUserByEmail(input.email);
      if (!owner) throw new ApiError("internal", "The owner account was not saved.");
      await setBootstrapOwner(owner.id, owner.email);

      const space = await createSpace(ctx, { name: input.spaceName, ownerUserId: owner.id, timeZone: input.timeZone });
      const ref = spaceRefOf(space);
      // Setup is the owner's own act: its agents follow the owner's default (`autonomyByDefault`).
      const creator = { userId: owner.id, owner: true };
      // The owner and the space exist now: from here a failed step is logged and skipped, never
      // the end of setup. The owner lands in what was made and can add the rest from the app.
      const attempt = async <T>(step: string, fn: () => Promise<T>): Promise<T | null> => {
        try {
          return await fn();
        } catch (err) {
          // The error's name only, not `err`: a message could carry what the owner typed at setup,
          // which the redactor does not know.
          req.log.error({ step, spaceId: space.id, errName: err instanceof Error ? err.name : "error" }, "setup: a step failed; carrying on");
          return null;
        }
      };
      // Every agent's thread exists from the start. The main agent's is opened last, so it heads
      // the chat list (newest activity first), and it is the chat the app opens.
      const teamIds: string[] = [];
      for (const key of team) {
        const installed = await attempt(`install ${key}`, () => ctx.market.install(ref, key, { allowExisting: true, by: creator }));
        if (!installed) continue;
        teamIds.push(installed.id);
        await attempt(`open the chat of ${key}`, () => deps.engine.threads.open(ref, installed.id));
      }
      let agentId: string | null = teamIds[0] ?? null;
      if (input.lead && leadPick) {
        const lead = input.lead;
        const installed = await attempt("install the main agent", () =>
          ctx.market.install(ref, leadPick.agent, { allowExisting: true, by: creator }),
        );
        if (installed) {
          await attempt("shape the main agent", () => shapeLead(ref, installed.id, lead));
          await attempt("draw the main agent's lines", () => leadLines(ref, installed.id, teamIds));
          await attempt("open the main agent's chat", () => deps.engine.threads.open(ref, installed.id));
          agentId = installed.id;
        }
      }
      forwardCookies(res, reply);
      return reply.code(201).send({
        user: { id: owner.id, name: owner.name, email: owner.email },
        spaceId: space.id,
        agentId,
      });
    },
  );

  // ── Sign-in and sign-out ──────────────────────────────────────────────────

  app.post(
    "/api/auth/sign-in",
    { config: none, schema: { body: signInInput, response: { 200: z.object({ user: userSchema }) } } },
    async (req, reply) => {
      limitTries("sign-in", req, reply);
      const email = req.body.email;
      limitAccount(email, reply);
      const failed = (): ApiError => {
        accountFailures.fail(accountKey(email));
        return new ApiError("unauthenticated", SIGN_IN_FAILED);
      };
      let res: Response;
      try {
        res = await auth.api.signInEmail({
          body: { email, password: req.body.password },
          headers: authHeaders(req),
          asResponse: true,
        });
      } catch {
        throw failed();
      }
      if (!res.ok) throw failed();
      const body = (await res.json()) as { user?: { id: string; name: string; email: string } };
      if (!body.user) throw failed();
      accountFailures.reset(accountKey(email));
      forwardCookies(res, reply);
      return { user: { id: body.user.id, name: body.user.name, email: body.user.email } };
    },
  );

  app.post("/api/auth/sign-out", { config: none }, async (req, reply) => {
    try {
      const res = await auth.api.signOut({ headers: authHeaders(req), asResponse: true });
      forwardCookies(res, reply);
    } catch {
      // ignore: not signed in, so signing out is still done
    }
    return reply.code(204).send();
  });

  // BetterAuth's own endpoints (get-session, …). Sign-up is closed: setup is the only way in.
  void app.register((scope, _opts, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string" }, (_req, body, next) => next(null, body));
    scope.route({
      method: ["GET", "POST"],
      url: "/api/auth/*",
      config: none,
      handler: async (req, reply) => {
        const path = req.url.split("?")[0] ?? "";
        if (path.startsWith("/api/auth/sign-up"))
          return reply.code(403).send(errorBody("forbidden", "This app has an owner already. Sign in instead."));
        // A password change goes through `POST /api/account/password`, which limits wrong tries.
        if (path === "/api/auth/change-password") return reply.code(404).send(errorBody("not_found", "That was not found."));
        const signIn = req.method === "POST" && path.startsWith("/api/auth/sign-in");
        const body = typeof req.body === "string" && req.body.length ? req.body : undefined;
        const email = signIn ? emailOf(body) : null;
        if (signIn) {
          limitTries("sign-in", req, reply);
          if (email) limitAccount(email, reply);
        }
        const url = new URL(req.url, deps.config.publicUrl);
        const res = await auth.handler(
          new Request(url, { method: req.method, headers: authHeaders(req), ...(body ? { body } : {}) }),
        );
        if (email) {
          if (res.ok) accountFailures.reset(accountKey(email));
          else accountFailures.fail(accountKey(email));
        }
        void reply.code(res.status);
        res.headers.forEach((value, key) => {
          if (key !== "set-cookie" && key !== "content-length") void reply.header(key, value);
        });
        forwardCookies(res, reply);
        return reply.send(res.body ? Buffer.from(await res.arrayBuffer()) : null);
      },
    });
    done();
  });

  // ── Harnesses ─────────────────────────────────────────────────────────────

  app.get("/api/harnesses", async (req) => {
    const space = spaceOf(req);
    const items: HarnessDto[] = [];
    for (const { pluginId, value: h } of deps.kernel.registry(space.id).harnesses()) {
      let models: { id: string; name: string }[] = [];
      try {
        models = (await h.models()).map((m) => ({ id: m.id, name: m.name }));
      } catch (err) {
        req.log.debug({ err, pluginId }, "harness model list failed: shown empty");
        models = [];
      }
      items.push({
        id: h.id,
        name: h.name,
        models,
        reportsCost: h.capabilities.cost !== "none",
        untrusted: h.capabilities.untrusted === true,
        extraDirs: h.capabilities.extraDirs === true,
        pluginId,
      });
    }
    return { items };
  });
}
