// The isolation self-test as the API runs and serves it (design 9.3, step W3).
//
// At boot, `checkIsolationAtBoot` runs it once, logs the verdict, and stops the boot only with
// `POLVO_REQUIRE_ISOLATION=1`; otherwise it is reported and nothing else changes.
//
// `polvo verify` is a separate process and cannot read this one's memory. It also cannot run the
// test itself and tell the truth: a shell opened into the container (`docker compose exec -u polvo`)
// does not hold the service's ambient capabilities, so its privilege drop would fail for reasons
// that say nothing about the running API, and it would test its own process, not the one that
// starts runs. So it asks the running API, over a UNIX socket in a folder only the API's own user
// can enter (`<POLVO_DATA_DIR>/ops/api.sock`, folder 0700, socket 0600): the filesystem is the
// authentication, no token and no TCP port. The API runs the checks again and answers.
import { chmod, mkdir, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { Server, ServerResponse } from "node:http";
import path from "node:path";

import { errorMessage } from "@polvo/base";
import type { IsolationReport, IsolationSelfTest } from "@polvo/engine";
import type { IsolationReportDto } from "@polvo/shared";
import type { Logger } from "pino";

/** Where the running API answers `polvo verify`. */
export const opsSocketPath = (dataDir: string): string => path.join(dataDir, "ops", "api.sock");

/** What a host that does not run the self-test answers (tests, hand-built deps). */
export const ISOLATION_NOT_RUN: IsolationReportDto = {
  status: "not_run",
  ran: false,
  ranAt: null,
  passed: false,
  probeUid: null,
  reason: "This server does not run the isolation self-test.",
  lines: [],
};

/** The agent's computer group of a report: its own lines, or one saying it is off. */
function computerReportLines(r: IsolationReport | IsolationReportDto): string[] {
  if (!r.computerOn) return ["Agent's computer: off (POLVO_COMPUTER is not on)."];
  const lines = r.computerLines ?? [];
  if (!lines.length) return ["Agent's computer: not tested yet."];
  const ok = lines.every((l) => l.ok);
  return [
    ok ? "Agent's computer: passed." : "Agent's computer: FAILED. No run gets the computer.",
    ...lines.map((l) => `  ${l.ok ? "pass" : "FAIL"}  ${l.name}: ${l.reason}`),
  ];
}

type SandcrabStatus = NonNullable<IsolationReportDto["sandcrab"]>;

/** The Sandcrab server of a report (`POLVO_ISOLATION=sandcrab`); nothing without one. */
function sandcrabReportLines(s: SandcrabStatus | undefined): string[] {
  if (!s) return [];
  const where = `${s.socketPath}, template ${s.template}`;
  if (!s.reachable) return [`Sandcrab: NOT REACHABLE (${where}). Harness runs cannot start.`, ...(s.reason ? [`  ${s.reason}`] : [])];
  const head =
    s.selftestOk === true && !s.reason
      ? `Sandcrab: reachable, self-test passed (${s.backend ?? "unknown backend"}; ${where}).`
      : `Sandcrab: reachable, self-test ${s.selftestOk === false ? "FAILED" : "NOT KNOWN"} (${where}).`;
  return [head, ...(s.reason ? [`  ${s.reason}`] : []), ...polvoSiteLines(s.polvoSite)];
}

/** The start's `polvo-site --help` in a sandbox (issue #84); nothing before it ran. */
function polvoSiteLines(c: SandcrabStatus["polvoSite"]): string[] {
  if (!c) return [];
  if (c.ok) return ["  pass  polvo-site in a sandbox: it runs, so agents can build pages."];
  return [`  FAIL  polvo-site in a sandbox: agents cannot build pages. ${c.reason ?? ""}`.trimEnd()];
}

/** The Sandcrab server of a report is fine, or there is none; so is `polvo-site` in its sandbox. */
export const sandcrabOk = (r: Pick<IsolationReportDto, "sandcrab">): boolean =>
  !r.sandcrab ||
  (r.sandcrab.reachable && r.sandcrab.selftestOk === true && r.sandcrab.reason === null && r.sandcrab.polvoSite?.ok !== false);

/** The lines of a report, for a log or a terminal. */
export function reportLines(r: (IsolationReport & Pick<IsolationReportDto, "sandcrab">) | IsolationReportDto): string[] {
  const head =
    r.status === "passed"
      ? `Isolation self-test passed, as uid ${r.probeUid} at ${r.ranAt}.`
      : r.status === "failed"
        ? `Isolation self-test FAILED${r.probeUid !== null ? `, as uid ${r.probeUid}` : ""}${r.ranAt ? ` at ${r.ranAt}` : ""}.`
        : r.status === "not_applicable"
          ? "Isolation self-test: not applicable."
          : "Isolation self-test: not run.";
  return [
    head,
    ...r.lines.map((l) => `  ${l.ok ? "pass" : "FAIL"}  ${l.name}: ${l.reason}`),
    ...(r.reason ? [`  ${r.reason}`] : []),
    ...computerReportLines(r),
    ...sandcrabReportLines(r.sandcrab),
  ];
}

/**
 * May a run skip its harness's permission prompts on this host? The hook autonomy (design 9.3,
 * W11) builds on, not autonomy itself: yes only with `users` isolation and a self-test that ran in
 * this process and passed, so the walls were tested, not assumed. Never with `none` (the unsafe
 * option has no wall), a failed or skipped self-test, or outside the workspace container (the
 * self-test is not applicable there). W11 adds its own conditions on top (profile, data folder,
 * the agent's setting); none of them can turn this answer from false to true.
 */
export function permissionsMaySkip(
  isolation: "none" | "users",
  report: Pick<IsolationReport | IsolationReportDto, "status" | "passed"> | null | undefined,
): boolean {
  return isolation === "users" && report?.status === "passed" && report.passed;
}

/**
 * Runs the self-test at boot (after the egress proxy listens) and logs the verdict. Throws only
 * when `requireIsolation` is set and the test did not pass (failed, or not applicable).
 */
export async function checkIsolationAtBoot(
  isolation: IsolationSelfTest,
  o: { requireIsolation: boolean; log: Pick<Logger, "info" | "warn" | "error"> },
): Promise<IsolationReport> {
  const r = await isolation.run();
  const text = reportLines(r).join("\n");
  if (r.status === "passed") o.log.info(text);
  else if (r.status === "failed") o.log.error(text);
  else o.log.info(text);
  if (o.requireIsolation && !r.passed)
    throw new Error(
      `POLVO_REQUIRE_ISOLATION=1 and the isolation self-test did not pass, so the API does not start.\n${text}`,
    );
  if (r.status === "failed")
    o.log.warn(
      "isolation self-test failed: reported only (POLVO_REQUIRE_ISOLATION is off). The API starts and runs are built as before.",
    );
  return r;
}

export interface OpsSocket {
  listen(): Promise<string>;
  close(): Promise<void>;
}

/**
 * The API's side of `polvo verify`: `POST /isolation/run` tests again; `GET /isolation` reads.
 * `sandcrab`: with `POLVO_ISOLATION=sandcrab`, the server's status, asked at each answer.
 */
export function createOpsSocket(o: {
  socketPath: string;
  isolation: IsolationSelfTest;
  log: Pick<Logger, "warn">;
  sandcrab?: () => Promise<SandcrabStatus>;
}): OpsSocket {
  const withSandcrab = async (r: IsolationReport): Promise<IsolationReport & Pick<IsolationReportDto, "sandcrab">> =>
    o.sandcrab ? { ...r, sandcrab: await o.sandcrab() } : r;
  let server: Server | null = null;
  const answer = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  return {
    async listen() {
      const dir = path.dirname(o.socketPath);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      // A socket left by a process that died: nothing answers on it.
      await rm(o.socketPath, { force: true });
      server = createServer((req, res) => {
        if (req.url === "/isolation" && req.method === "GET") {
          withSandcrab(o.isolation.report()).then(
            (r) => answer(res, 200, r),
            (err: unknown) => answer(res, 500, { error: errorMessage(err) }),
          );
          return;
        }
        if (req.url === "/isolation/run" && req.method === "POST") {
          o.isolation.run().then(withSandcrab).then(
            (r) => answer(res, 200, r),
            (err: unknown) => answer(res, 500, { error: errorMessage(err) }),
          );
          return;
        }
        answer(res, 404, { error: "Unknown ops request." });
      });
      const s = server;
      await new Promise<void>((resolve, reject) => {
        s.once("error", reject);
        s.listen(o.socketPath, () => {
          s.off("error", reject);
          resolve();
        });
      });
      await chmod(o.socketPath, 0o600);
      return o.socketPath;
    },
    async close() {
      const s = server;
      server = null;
      if (!s) return;
      await new Promise<void>((resolve) => s.close(() => resolve()));
      await rm(o.socketPath, { force: true }).catch((err: unknown) =>
        o.log.warn({ err }, "could not remove the ops socket"),
      );
    },
  };
}

/** `polvo verify`'s side: asks the running API to test again. Rejects with a sentence for a person. */
export function askIsolation(
  socketPath: string,
  o: { timeoutMs?: number } = {},
): Promise<IsolationReportDto> {
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath, path: "/isolation/run", method: "POST", timeout: o.timeoutMs ?? 60_000 },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body) as IsolationReportDto & { error?: string };
            if (res.statusCode !== 200)
              reject(new Error(parsed.error ?? `The API answered ${res.statusCode}.`));
            else resolve(parsed);
          } catch (err) {
            reject(new Error("The API's answer was not JSON.", { cause: err }));
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("The API did not answer in time.")));
    req.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ECONNREFUSED")
        reject(
          new Error(
            `The API is not running (nothing answers on ${socketPath}). \`polvo verify\` asks the running server; start it first.`,
          ),
        );
      else if (err.code === "EACCES")
        reject(
          new Error(
            `No access to ${socketPath}: run \`polvo verify\` as the user the API runs as (polvo).`,
          ),
        );
      else reject(err);
    });
    req.end();
  });
}
