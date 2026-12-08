import {
  compareVersions,
  prereleaseOf,
  updateRequestInput,
  versionNewer,
  type PrereleaseListDto,
  type UpdateInfoDto,
  type UpdateStatusDto,
} from "@polvo/shared";

import { HttpError, conflict, invalid, parse, route } from "../http";

/**
 * `/api/instance/update` in the demo (Settings › Updates): a pretend server install on 0.4.0, with
 * a newer release and two version branches' builds. Each state of the page is a scenario:
 * `setUpdatesMock(s)` in tests, and in a browser the page address's `?updates=<scenario>` or the
 * localStorage key `polvo.mock.updates`, read on every request. "Update" starts a pretend update
 * that walks its steps a second and a half each and ends on the new version.
 */
export const UPDATES_SCENARIOS = [
  "available",
  "up_to_date",
  "checking",
  "unreachable",
  "no_helper",
  "prerelease",
  "updating",
  "succeeded",
  "not_verified",
  "failed",
  "rolled_back",
  "refused",
  "refused_unread",
  "stuck",
  "stale",
  "failed_then_upgraded",
] as const;
export type UpdatesMock = (typeof UPDATES_SCENARIOS)[number];

const KEY = "polvo.mock.updates";
const STEP_MS = 1_500;
const WALK = ["resolve", "backup", "fetch", "pull", "start", "verify"] as const;

export const MOCK_RELEASE = "0.4.0";
export const MOCK_NEWEST = "0.4.1";
export const MOCK_BUILDS = {
  newest: "0.5.0-pre.1287.g3f2a9c1b7d04",
  older: "0.5.0-pre.1250.g8d1e5a0c2b97",
  oldest: "0.5.0-pre.1200.g0a1b2c3d4e5f",
  patch: "0.4.1-pre.1180.g5e6f7a8b9c0d",
} as const;
const REPO = "https://github.com/polvera-org/polvo-bot";

let scenario: UpdatesMock = "available";
/** The pretend update started with "Update", and the version it ends on. */
let started: { job: UpdateStatusDto; at: number } | null = null;
let installed: string | null = null;

/** Picks the scenario (tests), and forgets any pretend update. */
export const setUpdatesMock = (s: UpdatesMock): void => {
  scenario = s;
  started = null;
  installed = null;
};

const isScenario = (v: string | null): v is UpdatesMock => UPDATES_SCENARIOS.includes(v as UpdatesMock);

function current(): UpdatesMock {
  try {
    const fromPage = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("updates");
    if (isScenario(fromPage)) return fromPage;
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    if (isScenario(stored)) return stored;
  } catch {
    // ignore: no storage, so the switch in memory decides
  }
  return scenario;
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The version the pretend server runs: the update's, once one finished. */
function running(s: UpdatesMock): string {
  if (installed) return installed;
  if (s === "prerelease") return MOCK_BUILDS.older;
  return s === "succeeded" || s === "not_verified" || s === "failed_then_upgraded" ? MOCK_NEWEST : MOCK_RELEASE;
}

function job(s: UpdatesMock): UpdateStatusDto | null {
  const base = {
    schema: 1 as const,
    id: "0b8f0e6e-3c1a-4b5e-9a57-1b2c3d4e5f60",
    kind: "release" as const,
    from: MOCK_RELEASE,
    to: MOCK_NEWEST,
    branch: null,
    sha: null,
    backup: `pre-upgrade-${MOCK_RELEASE}-to-${MOCK_NEWEST}-20261207T101500Z.tar`,
    verified: true,
    message: null,
    log: [
      "Backing up to pre-upgrade-0.4.0-to-0.4.1-20261207T101500Z.tar",
      "Fetching the release files of 0.4.1",
      "Pulling ghcr.io/polvera-org/polvo:0.4.1",
      "Starting the stack",
    ],
    exitCode: null,
    startedAt: ago(12),
    updatedAt: ago(1),
    finishedAt: null,
  };
  switch (s) {
    case "updating":
      return { ...base, state: "running", step: "pull", backup: null, verified: null, message: "Downloading the new version." };
    case "stuck":
      // A request the server's helper never took: the API's waiting job, five minutes old.
      return {
        ...base,
        state: "running",
        step: "resolve",
        backup: null,
        verified: null,
        message: "Waiting for the server to start the update.",
        log: [],
        startedAt: ago(5),
        updatedAt: ago(5),
      };
    case "stale":
      // The helper's status, left on "running" when the host rebooted mid-update: it moved last
      // 75 minutes ago, past the hour systemd allows the helper.
      return {
        ...base,
        state: "running",
        step: "pull",
        backup: null,
        verified: null,
        message: "Downloading the new version.",
        startedAt: ago(80),
        updatedAt: ago(75),
      };
    case "refused_unread":
      // The helper's refusal of a request it could not read: no id, no kind.
      return {
        ...base,
        id: null,
        kind: null,
        to: null,
        state: "refused",
        step: "done",
        backup: null,
        verified: null,
        message: "The update request was refused: it is not one this server accepts. Nothing was changed.",
        log: [],
        exitCode: 1,
        finishedAt: ago(1),
      };
    case "succeeded":
    case "not_verified":
      return {
        ...base,
        state: "succeeded",
        step: "done",
        verified: s === "succeeded",
        message: `Updated to ${MOCK_NEWEST}.`,
        exitCode: 0,
        finishedAt: ago(1),
      };
    case "failed":
    // "failed_then_upgraded": the same failure, after the owner updated another way (polvo upgrade
    // on the server), so the install no longer runs the version it started from.
    case "failed_then_upgraded":
      return {
        ...base,
        state: "failed",
        step: "fetch",
        backup: null,
        message: "The release files could not be downloaded. Check the server's connection and try again.",
        log: [...base.log.slice(0, 2), "curl: (6) Could not resolve host: github.com", "Nothing was changed."],
        exitCode: 1,
        finishedAt: ago(1),
      };
    case "rolled_back":
      return {
        ...base,
        kind: "prerelease",
        to: MOCK_BUILDS.newest,
        branch: "v0.5.0",
        sha: "3f2a9c1b7d04",
        backup: `pre-upgrade-${MOCK_RELEASE}-to-${MOCK_BUILDS.newest}-20261207T101500Z.tar`,
        state: "rolled_back",
        step: "rollback",
        message: "The new version did not pass its checks; the old one is running again.",
        log: [...base.log, "Health check failed: /health answered 503", "Rolling back to 0.4.0", "0.4.0 is running and verified."],
        exitCode: 12,
        finishedAt: ago(1),
      };
    case "refused":
      return {
        ...base,
        state: "refused",
        step: "resolve",
        backup: null,
        message: "That build is older than the installed version. Polvo only moves forward.",
        log: [],
        exitCode: 14,
        finishedAt: ago(1),
      };
    default:
      return null;
  }
}

/** The pretend update, one step every `STEP_MS`, ending on the version it was asked for. */
function walked(): UpdateStatusDto | null {
  if (!started) return null;
  const i = Math.floor((Date.now() - started.at) / STEP_MS);
  const now = new Date().toISOString();
  if (i < WALK.length) return { ...started.job, step: WALK[i]!, updatedAt: now };
  installed = started.job.to;
  return {
    ...started.job,
    state: "succeeded",
    step: "done",
    verified: true,
    exitCode: 0,
    updatedAt: now,
    finishedAt: now,
    message: `Updated to ${started.job.to}.`,
  };
}

const build = (version: string, minutes: number) => {
  const pre = prereleaseOf(version)!;
  return { version, sha: pre.sha, builtAt: ago(minutes), commitUrl: `${REPO}/commit/${pre.sha}` };
};

const BRANCHES = [
  { branch: "v0.5.0", builds: [build(MOCK_BUILDS.newest, 40), build(MOCK_BUILDS.older, 60 * 26), build(MOCK_BUILDS.oldest, 60 * 72)] },
  // A build whose date GitHub gave did not parse: the page shows no "Built" row.
  { branch: "v0.4.1", builds: [{ ...build(MOCK_BUILDS.patch, 0), builtAt: null }] },
];

const never = () => new Promise<never>(() => undefined);

export const routes = [
  route("GET", "/instance/update", (): UpdateInfoDto | Promise<never> => {
    const s = current();
    if (s === "checking") return never();
    const theJob = walked() ?? job(s);
    const version = running(s);
    const pre = prereleaseOf(version);
    const newest = s === "up_to_date" ? version : MOCK_NEWEST;
    return {
      running: { version, build: pre?.sha ?? null, channel: pre ? "prerelease" : "release", branch: pre?.branch ?? null },
      helper: s === "no_helper" ? "absent" : "available",
      release:
        s === "unreachable"
          ? null
          : {
              newest: { version: newest, publishedAt: ago(60 * 24 * 3), url: `${REPO}/releases/tag/v${newest}` },
              newer: versionNewer(newest, version),
            },
      job: theJob,
      request: theJob?.state === "running" && theJob.step === "resolve" ? { since: theJob.startedAt } : null,
      checkedAt: new Date().toISOString(),
    };
  }),

  route("GET", "/instance/update/prereleases", (): PrereleaseListDto | Promise<never> => {
    const s = current();
    if (s === "checking") return never();
    if (s === "unreachable") return { branches: [], reachable: false };
    const version = running(s);
    return {
      reachable: true,
      branches: [...BRANCHES]
        .sort((a, b) => compareVersions(b.branch, a.branch))
        .map((b) => ({ ...b, builds: b.builds.map((x) => ({ ...x, newer: versionNewer(x.version, version) })) })),
    };
  }),

  route(
    "POST",
    "/instance/update",
    (ctx) => {
      const s = current();
      const input = parse(updateRequestInput, ctx.body);
      if (s === "no_helper")
        throw new HttpError("not_configured", "Updates from the app need a server install. On this machine run: sudo polvo upgrade");
      const theJob = walked() ?? job(s);
      if (theJob?.state === "running") throw conflict("An update is already running.");
      const from = running(s);
      let to: string;
      if (input.kind === "prerelease") {
        const found = BRANCHES.find((b) => b.branch === input.branch)?.builds.find((b) => b.sha === input.sha);
        if (!found) throw invalid("No build of that commit was found.");
        to = found.version;
      } else {
        if (input.version !== MOCK_NEWEST) throw invalid("That is not the newest release. Check again, then pick the one shown.");
        to = input.version;
      }
      if (!versionNewer(to, from))
        throw invalid(`${to} is older than the installed ${from}. Database changes cannot be undone, so polvo only moves forward.`);
      const at = ctx.now();
      const pending: UpdateStatusDto = {
        schema: 1,
        id: ctx.uuid(),
        kind: input.kind,
        state: "running",
        step: "resolve",
        from,
        to,
        branch: input.kind === "prerelease" ? input.branch : null,
        sha: input.kind === "prerelease" ? input.sha : null,
        backup: null,
        verified: null,
        message: "Waiting for the server to start the update.",
        log: [],
        exitCode: null,
        startedAt: at,
        updatedAt: at,
        finishedAt: null,
      };
      started = { job: pending, at: Date.now() };
      return { job: pending };
    },
    202,
  ),
];
