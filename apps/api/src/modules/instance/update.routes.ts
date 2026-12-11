// Updating the install from the app (design docs/plans/prerelease-channel.design.md, section 6):
// what runs and what is out, the pre-release builds of each version branch, and the request to
// the host's `polvo-update` helper. The install owner only, on every route.
import { randomUUID } from "node:crypto";

import {
  prereleaseListSchema,
  prereleaseOf,
  updateInfoSchema,
  updateQuery,
  updateRequestInput,
  updateStartResult,
  versionNewer,
} from "@polvo/shared";
import type { PrereleaseListDto, UpdateInfoDto, UpdateRequestInput, UpdateStatusDto } from "@polvo/shared";
import type { FastifyRequest } from "fastify";

import type { RouteContext, ZApp } from "../../app.js";
import { requireInstanceOwner } from "../../http/context.js";
import { ApiError } from "../../http/errors.js";
import {
  DEFAULT_REPO,
  STATUS_DIR,
  createDiscovery,
  readHelper,
  readPendingRequest,
  readStatus,
  requestDirOf,
  requestPending,
  requestSince,
  writeRequest,
} from "../../updates.js";
import type { UpdateDeps } from "../../updates.js";

const OWNER_ONLY = "Only the owner of this install can update it.";
const ALREADY_RUNNING = "An update is already running.";
/** What the job says between the request and the helper taking it. */
const WAITING = "Waiting for the server to start the update.";

/** The command that does the same on the server, for an install without the helper (as the page gives it). */
export function cliOf(req: UpdateRequestInput): string {
  return req.kind === "prerelease"
    ? `sudo polvo upgrade --branch ${req.branch} --sha ${req.sha}`
    : `sudo polvo upgrade ${req.version}`;
}

/** Forward only (design 5.1): the target must be newer than what runs. */
function forwardOnly(to: string, installed: string): void {
  if (versionNewer(to, installed)) return;
  if (to === installed) throw new ApiError("validation_error", `${to} is already installed.`);
  throw new ApiError(
    "validation_error",
    `${to} is older than the installed ${installed}. Database changes cannot be undone, so polvo only moves forward.`,
  );
}

/** A job as running, from what was asked: the answer to the POST, and the job until the helper takes it. */
function waitingJob(
  o: { id: string | null; kind: UpdateStatusDto["kind"]; from: string; to: string | null; branch: string | null; sha: string | null },
  at: string,
): UpdateStatusDto {
  return {
    schema: 1,
    ...o,
    state: "running",
    step: "resolve",
    backup: null,
    verified: null,
    message: WAITING,
    log: [],
    exitCode: null,
    startedAt: at,
    updatedAt: at,
    finishedAt: null,
  };
}

export function updateRoutes(app: ZApp, ctx: RouteContext): void {
  const { deps } = ctx;
  const none = { space: "none" } as const;

  // Read per request, so a test can point them elsewhere on a running app.
  const env = (): UpdateDeps => ({
    fetch: deps.updates?.fetch ?? ((...a) => fetch(...a)),
    now: deps.updates?.now ?? Date.now,
    statusDir: deps.updates?.statusDir ?? STATUS_DIR,
    requestDir: deps.updates?.requestDir ?? requestDirOf(deps.config.dataDir),
  });
  const discovery = createDiscovery({ fetch: (...a) => env().fetch(...a), now: () => env().now() });

  const running = (): UpdateInfoDto["running"] => {
    const pre = prereleaseOf(deps.version);
    return {
      version: deps.version,
      build: pre?.sha ?? null,
      channel: pre ? "prerelease" : "release",
      branch: pre?.branch ?? null,
    };
  };

  // A malformed status.json is logged once, not on every poll.
  let lastMalformed: string | null = null;
  const status = (req: FastifyRequest, dir: string): UpdateStatusDto | null => {
    const current = readStatus(dir, (raw) => {
      if (raw === lastMalformed) return;
      lastMalformed = raw;
      req.log.warn({ bytes: raw.length }, "update: the helper's status.json is malformed; shown as no update");
    });
    if (current && current.state !== "running") deps.updateHistory?.recordStatus(current);
    return current;
  };

  /**
   * The helper's status, or the request it has not taken yet (a newer job than any status). Any
   * request file counts, one it cannot read too (no id, no kind), so GET and POST agree that an
   * update waits.
   */
  const jobOf = (req: FastifyRequest, e: UpdateDeps, from: string, since: string | null): UpdateStatusDto | null => {
    const current = status(req, e.statusDir);
    if (since === null) return current;
    const pending = readPendingRequest(e.requestDir);
    if (pending && pending.id === current?.id) return current;
    return waitingJob(
      {
        id: pending?.id ?? null,
        kind: pending?.kind ?? null,
        from,
        to: pending?.version ?? null,
        branch: pending?.branch ?? null,
        sha: pending?.sha ?? null,
      },
      since,
    );
  };

  app.get(
    "/api/instance/update",
    { config: none, schema: { querystring: updateQuery, response: { 200: updateInfoSchema } } },
    async (req): Promise<UpdateInfoDto> => {
      await requireInstanceOwner(req, OWNER_ONLY);
      const e = env();
      const helper = readHelper(e.statusDir);
      const now = running();
      const look = await discovery.latest(helper?.repo ?? DEFAULT_REPO, { refresh: req.query.refresh === "1" });
      const since = requestSince(e.requestDir);
      return {
        running: now,
        helper: helper ? "available" : "absent",
        release: look.reachable
          ? { newest: look.newest, newer: look.newest !== null && versionNewer(look.newest.version, now.version) }
          : null,
        job: jobOf(req, e, now.version, since),
        request: since === null ? null : { since },
        checkedAt: new Date().toISOString(),
      };
    },
  );

  app.get(
    "/api/instance/update/prereleases",
    { config: none, schema: { querystring: updateQuery, response: { 200: prereleaseListSchema } } },
    async (req): Promise<PrereleaseListDto> => {
      await requireInstanceOwner(req, OWNER_ONLY);
      const repo = readHelper(env().statusDir)?.repo ?? DEFAULT_REPO;
      const look = await discovery.prereleases(repo, { refresh: req.query.refresh === "1" });
      const installed = deps.version;
      return {
        reachable: look.reachable,
        branches: look.branches.map((b) => ({
          branch: b.branch,
          builds: b.builds.map((x) => ({ ...x, newer: versionNewer(x.version, installed) })),
        })),
      };
    },
  );

  app.post(
    "/api/instance/update",
    { config: none, schema: { body: updateRequestInput, response: { 202: updateStartResult } } },
    async (req, reply) => {
      await requireInstanceOwner(req, OWNER_ONLY);
      const input = req.body;
      const e = env();
      const helper = readHelper(e.statusDir);
      if (!helper)
        throw new ApiError("not_configured", `Updates from the app need a server install. On this machine run: ${cliOf(input)}`);
      if (status(req, e.statusDir)?.state === "running" || requestPending(e.requestDir))
        throw new ApiError("conflict", ALREADY_RUNNING);

      // What the request installs. The helper finds the build again by itself; this is only to
      // refuse early what it would refuse, and to name the version on the page.
      let to: string;
      if (input.kind === "prerelease") {
        const look = await discovery.prereleases(helper.repo);
        if (!look.reachable)
          throw new ApiError("upstream_error", "GitHub cannot be reached right now, so that build cannot be checked. Try again in a minute.");
        const build = look.branches.find((b) => b.branch === input.branch)?.builds.find((b) => b.sha === input.sha);
        if (!build) throw new ApiError("validation_error", "No build of that commit was found.");
        to = build.version;
      } else {
        // Only the release the page offers: the newest. Any other version would fail later, on
        // the server, where the owner sees less of why.
        const look = await discovery.latest(helper.repo);
        if (!look.reachable)
          throw new ApiError("upstream_error", "GitHub cannot be reached right now, so that release cannot be checked. Try again in a minute.");
        if (look.newest?.version !== input.version)
          throw new ApiError("validation_error", "That is not the newest release. Check again, then pick the one shown.");
        to = input.version;
      }
      const installed = deps.version;
      forwardOnly(to, installed);

      const id = randomUUID();
      try {
        writeRequest(e.requestDir, input, id);
      } catch (err) {
        // Another request landed between the check and the write.
        if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ApiError("conflict", ALREADY_RUNNING);
        throw err;
      }
      req.log.info({ updateId: id, kind: input.kind, to }, "update: asked the host helper");
      const job = waitingJob(
        {
          id,
          kind: input.kind,
          from: installed,
          to,
          branch: input.kind === "prerelease" ? input.branch : null,
          sha: input.kind === "prerelease" ? input.sha : null,
        },
        new Date().toISOString(),
      );
      return reply.code(202).send({ job });
    },
  );
}
