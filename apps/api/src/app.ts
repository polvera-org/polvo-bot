// `createApp(deps)`: the Fastify app with every route, the guard, the error contract and static
// hosting. It does not listen, open spaces or start packages: `assemble` does that (src/main.ts).
// `createVoiceApp(deps)`: the voice listener's app, ElevenLabs' one route and nothing else.
import { randomUUID } from "node:crypto";

import multipart from "@fastify/multipart";
import { pagesRoutes } from "@polvo/pages";
import { MAX_ATTACHMENT_BYTES } from "@polvo/shared";
import Fastify from "fastify";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { createAuth } from "./auth.js";
import type { Auth } from "./auth.js";
import type { ApiDeps } from "./deps.js";
import { userOf, spaceOf } from "./http/context.js";
import { ApiError, PLAIN_NOT_FOUND, errorBody, handleError } from "./http/errors.js";
import { API_ROUTER_OPTIONS, createGuard, isPublicPath } from "./http/guard.js";
import { securityHeaders } from "./http/security-headers.js";
import { DEFAULT_TRUSTED_PROXY, trustedProxyCheck } from "./http/trusted-proxy.js";
import { pageMakers } from "./pages-makers.js";
import { createMarket } from "./market/service.js";
import type { Market } from "./market/service.js";
import { accountRoutes } from "./modules/account/account.routes.js";
import { agentMemoryRoutes } from "./modules/agents/agent-memory.routes.js";
import { agentProfileRoutes } from "./modules/agents/agent-profile.routes.js";
import { agentRoutes } from "./modules/agents/agents.routes.js";
import { spaceFilesRoutes } from "./modules/agents/space-files.routes.js";
import { automationRoutes } from "./modules/automations/automations.routes.js";
import { callsRoutes } from "./modules/calls/calls.routes.js";
import type { CallReaperTimings } from "./modules/calls/live-calls.js";
import { dictationRoutes } from "./modules/calls/dictation.routes.js";
import { voiceRoutes } from "./modules/calls/voice.routes.js";
import { childrenRoutes } from "./modules/children/children.routes.js";
import { reviewRoutes } from "./modules/review/review.routes.js";
import { changeProposalRoutes } from "./modules/change-proposals/change-proposals.routes.js";
import { evalsRoutes } from "./modules/evals/evals.routes.js";
import { githubRoutes } from "./modules/github/github.routes.js";
import { instanceRoutes } from "./modules/instance/instance.routes.js";
import { updateRoutes } from "./modules/instance/update.routes.js";
import { marketRoutes } from "./modules/market/market.routes.js";
import { officeRoutes } from "./modules/office/office.routes.js";
import { pagesOpenRoutes } from "./modules/pages/pages-open.routes.js";
import { pluginRoutes } from "./modules/plugins/plugins.routes.js";
import { proposalRoutes } from "./modules/proposals/proposals.routes.js";
import { meRoutes } from "./modules/me/me.routes.js";
import { pushRoutes } from "./modules/push/push.routes.js";
import { runMemoryRoutes } from "./modules/runs/memory.routes.js";
import { runRoutes } from "./modules/runs/runs.routes.js";
import { sessionRoutes } from "./modules/sessions/sessions.routes.js";
import { settingsRoutes } from "./modules/settings/settings.routes.js";
import { folderDiskRoutes } from "./modules/settings/folder-disk.routes.js";
import { folderFilesRoutes } from "./modules/settings/folder-files.routes.js";
import { workspaceBranchesRoutes } from "./modules/settings/workspace-branches.routes.js";
import { skillRoutes } from "./modules/skills/skills.routes.js";
import { spaceRoutes } from "./modules/spaces/spaces.routes.js";
import { teamRoutes } from "./modules/team/team.routes.js";
import { threadRoutes } from "./modules/threads/threads.routes.js";
import { threadWorkspaceRoutes } from "./modules/threads/workspace.routes.js";
import { workLoopRoutes } from "./modules/work/work-loop.routes.js";
import { workRoutes } from "./modules/work/work.routes.js";
import { registerStatic } from "./static.js";
import { SSE_HEARTBEAT_MS } from "./http/sse.js";

export type App = FastifyInstance;
export type ZApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  ZodTypeProvider
>;

/** What every route module gets. */
export interface RouteContext {
  deps: ApiDeps;
  auth: Auth;
  market: Market;
  /** Comment line interval on SSE streams. */
  sseHeartbeatMs: number;
  /** When the calls routes end a call the page lost. Default `CALL_REAPER`. */
  callReaper?: Partial<CallReaperTimings>;
}

export interface RouteInfo {
  method: string;
  url: string;
  /** Reachable without a session (by the guard's public list). */
  public: boolean;
  space: boolean;
  /** Without a session: a 302 to the web app instead of a 401 (`config.signedOut`). */
  signedOutRedirect: boolean;
}

declare module "fastify" {
  interface FastifyInstance {
    /** Every route this app serves, for the route table in tests and the README. */
    polvoRoutes: RouteInfo[];
    polvoMarket: Market;
  }
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;

export interface CreateAppOptions {
  /** Prebuilt auth (tests reuse one). Default: `createAuth(deps.config)`. */
  auth?: Auth;
  /** Default 15 s. */
  sseHeartbeatMs?: number;
  callReaper?: Partial<CallReaperTimings>;
}

/**
 * Only the proxies of POLVO_TRUSTED_PROXY (default: the local hop, `tailscale serve` on the
 * homelab) may set the client address; a client-written `X-Forwarded-For` from anywhere else is
 * ignored (S-07). `req.ip` is then the one client address every limiter reads.
 */
function trustProxyOf(deps: ApiDeps): false | ((address: string) => boolean) {
  return deps.config.isolation === "users" ? trustedProxyCheck(deps.config.trustedProxy ?? DEFAULT_TRUSTED_PROXY) : false;
}

export async function createApp(deps: ApiDeps, opts: CreateAppOptions = {}): Promise<App> {
  const app = Fastify({
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- pins the logger generic to FastifyBaseLogger so ZApp matches
    loggerInstance: deps.log as FastifyBaseLogger,
    routerOptions: { ...API_ROUTER_OPTIONS },
    bodyLimit: 1024 * 1024,
    trustProxy: trustProxyOf(deps),
    requestIdHeader: false,
    genReqId: (req) => {
      const sent = req.headers["x-request-id"];
      return typeof sent === "string" && REQUEST_ID_RE.test(sent) ? sent : randomUUID();
    },
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(handleError);

  const auth = opts.auth ?? createAuth(deps.config);
  const market = createMarket(deps);
  app.decorate("polvoMarket", market);
  app.decorateRequest("authUser", null);
  app.decorateRequest("space", null);

  const routes: RouteInfo[] = [];
  app.decorate("polvoRoutes", routes);
  app.addHook("onRoute", (r) => {
    const methods = Array.isArray(r.method) ? r.method : [r.method];
    for (const method of methods) {
      if (method === "HEAD" || method === "OPTIONS") continue;
      routes.push({
        method,
        url: r.url,
        public: isPublicPath(r.url.replace(/\/\*$/, "/x")),
        space: r.config?.space !== "none",
        signedOutRedirect: r.config?.signedOut === "redirect",
      });
    }
  });

  // First, so the guard's refusals carry them too.
  app.addHook("onRequest", securityHeaders({ publicUrl: deps.config.publicUrl, pagesUrl: deps.config.pagesUrl }));
  app.addHook(
    "onRequest",
    createGuard(auth, { publicOrigin: deps.config.publicOrigin, allowedHosts: deps.config.allowedHosts ?? [] }),
  );
  app.addHook("onSend", async (req, reply) => {
    void reply.header("x-request-id", req.id);
  });

  await app.register(multipart, {
    limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 4 },
  });

  const ctx: RouteContext = {
    deps,
    auth,
    market,
    sseHeartbeatMs: opts.sseHeartbeatMs ?? SSE_HEARTBEAT_MS,
    ...(opts.callReaper ? { callReaper: opts.callReaper } : {}),
  };
  const z = app.withTypeProvider<ZodTypeProvider>();
  instanceRoutes(z, ctx);
  updateRoutes(z, ctx);
  spaceRoutes(z, ctx);
  accountRoutes(z, ctx);
  threadRoutes(z, ctx);
  threadWorkspaceRoutes(z, ctx);
  childrenRoutes(z, ctx);
  reviewRoutes(z, ctx);
  changeProposalRoutes(z, ctx);
  proposalRoutes(z, ctx);
  sessionRoutes(z, ctx);
  runRoutes(z, ctx);
  runMemoryRoutes(z, ctx);
  workRoutes(z, ctx);
  workLoopRoutes(z, ctx);
  agentRoutes(z, ctx);
  agentProfileRoutes(z, ctx);
  agentMemoryRoutes(z, ctx);
  spaceFilesRoutes(z, ctx);
  skillRoutes(z, ctx);
  teamRoutes(z, ctx);
  officeRoutes(z, ctx);
  settingsRoutes(z, ctx);
  workspaceBranchesRoutes(z, ctx);
  folderFilesRoutes(z, ctx);
  folderDiskRoutes(z, ctx);
  pluginRoutes(z, ctx);
  marketRoutes(z, ctx);
  automationRoutes(z, ctx);
  githubRoutes(z, ctx);
  evalsRoutes(z, ctx);
  pushRoutes(z, ctx);
  meRoutes(z, ctx);
  dictationRoutes(z, ctx);
  callsRoutes(z, ctx);
  pagesOpenRoutes(z, ctx);

  // Pages: the package's own routes, with its own error handler, under the guard.
  await app.register(pagesRoutes, {
    prefix: "/api/pages",
    service: deps.pages.service,
    resolve: (req) => {
      if (!req.authUser) return Promise.reject(new ApiError("unauthenticated", "Sign in first."));
      return Promise.resolve({ space: spaceOf(req), userId: userOf(req).id });
    },
    tools: () => deps.engine.tools,
    makers: pageMakers,
    approvalBinding:
      deps.pages.approvalBinding ??
      (async (space, approvalId) => (await deps.engine.approvals.view(space, approvalId)).binding),
  });

  if (deps.config.webDist) await registerStatic(app, deps.config.webDist);
  else
    app.setNotFoundHandler((req, reply) =>
      reply.code(404).send(errorBody("not_found", `No route for ${req.method} ${req.url.split("?")[0]}.`)),
    );

  return app;
}

export interface CreateVoiceAppOptions {
  /** Requests per minute in each bucket: refused keys per address, accepted per key (tests: a small number). */
  rateLimit?: number;
}

/**
 * The voice listener's app (POLVO_VOICE_URL, POLVO_VOICE_PORT): `POST /v1/responses` for
 * ElevenLabs, and a 404 for everything else. It has none of the app's guard (no session, cookie,
 * CSRF or space header): the route checks its own key and the live call. It does not listen;
 * `compose` starts it only when POLVO_VOICE_URL is set.
 */
export function createVoiceApp(deps: ApiDeps, opts: CreateVoiceAppOptions = {}): App {
  const app = Fastify({
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- pins the logger generic to FastifyBaseLogger so ZApp matches
    loggerInstance: deps.log as FastifyBaseLogger,
    routerOptions: { ...API_ROUTER_OPTIONS },
    trustProxy: trustProxyOf(deps),
    requestIdHeader: false,
    genReqId: () => randomUUID(),
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(handleError);
  app.decorateRequest("authUser", null);
  app.decorateRequest("space", null);

  const ctx = { deps, ...(opts.rateLimit !== undefined ? { rateLimit: opts.rateLimit } : {}) };
  const z = app.withTypeProvider<ZodTypeProvider>();
  voiceRoutes(z, ctx);

  app.setNotFoundHandler((_req, reply) => reply.code(404).send(errorBody("not_found", PLAIN_NOT_FOUND)));
  return app;
}
