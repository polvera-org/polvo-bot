// The computer gate's lines (agent-computer design 5.1, G1 and G2): a run user cannot read the
// API's environment, reach the database or the API's ports, or read others' files.
import path from "node:path";

import { errorMessage } from "@polvo/base";
import type { RunAs } from "@polvo/kernel";

import { databaseEndpoint } from "./probes.js";
import type { ReadableFile, ReadableFiles } from "./probes.js";
import {
  API_PORTS,
  DATA_DIR_NAMES,
  cline,
  describe,
  isFirewallRefusal,
  publicReadable,
} from "./ports.js";
import type { LineContext } from "./ports.js";
import type { ComputerCheckId, ComputerSelfTestOptions, IsolationLine } from "./self-test.js";

/** G1: `/proc/<api pid>/environ` holds every secret the API was started with. */
export async function environLine(
  c: LineContext,
  runAs: RunAs,
  co: ComputerSelfTestOptions,
): Promise<IsolationLine<ComputerCheckId>> {
  const pid = co.apiPid ?? process.pid;
  const file = `/proc/${pid}/environ`;
  const outcome = await c.probes
    .readAs(runAs, file, c.capsMs)
    .catch((err: unknown) => ({ kind: "failed" as const, reason: String(err) }));
  if (outcome.kind === "read")
    return cline(
      "api-environ-refused",
      false,
      `Uid ${runAs.uid} read ${file}: the API's secrets are open to it.`,
    );
  if (outcome.kind === "failed")
    return cline(
      "api-environ-refused",
      false,
      `The read probe as uid ${runAs.uid} did not run: ${outcome.reason}.`,
    );
  if (outcome.code !== "EACCES" && outcome.code !== "EPERM")
    return cline(
      "api-environ-refused",
      false,
      `Uid ${runAs.uid} on ${file}: ${outcome.code}, which is not a permission refusal (is ${pid} the API?).`,
    );
  return cline(
    "api-environ-refused",
    true,
    `Uid ${runAs.uid} was refused ${file} (${outcome.code}).`,
  );
}

/**
 * G1, SQLite: the database is files; a run user must be refused the landlord file (the space
 * files sit beside it under the same mode).
 */
async function sqliteDbLine(
  c: LineContext,
  runAs: RunAs,
  dir: string,
): Promise<IsolationLine<ComputerCheckId>> {
  const file = `${dir}/polvo.db`;
  const outcome = await c.probes
    .readAs(runAs, file, c.capsMs)
    .catch((err: unknown) => ({ kind: "failed" as const, reason: String(err) }));
  if (outcome.kind === "read")
    return cline("db-refused", false, `Uid ${runAs.uid} read the database file ${file}.`);
  if (outcome.kind === "failed")
    return cline(
      "db-refused",
      false,
      `The read probe as uid ${runAs.uid} did not run: ${outcome.reason}.`,
    );
  if (outcome.code !== "EACCES" && outcome.code !== "EPERM")
    return cline(
      "db-refused",
      false,
      `Uid ${runAs.uid} on ${file}: ${outcome.code}, which is not a permission refusal.`,
    );
  return cline(
    "db-refused",
    true,
    `Uid ${runAs.uid} was refused the database file ${file} (${outcome.code}).`,
  );
}

/**
 * G1: the database, at every address its host resolves to for the API, must refuse a run user
 * with the firewall's answer. The API's own connection is the control: a refusal of a database
 * the API cannot reach proves nothing. Only host and port appear in the line. SQLite: see
 * {@link sqliteDbLine}.
 */
export async function dbLine(
  c: LineContext,
  runAs: RunAs,
  co: ComputerSelfTestOptions,
): Promise<IsolationLine<ComputerCheckId>> {
  const { probes, connectMs } = c;
  if (!co.database)
    return cline("db-refused", false, "No database was given, so it could not be tested.");
  if (co.database.kind === "sqlite") return sqliteDbLine(c, runAs, co.database.dir);
  const at = databaseEndpoint(co.database.url);
  if (!at)
    return cline(
      "db-refused",
      false,
      "DATABASE_URL names no TCP host and port that could be tested (or could not be parsed).",
    );
  const addrs = await probes.resolveHost(at.host).catch(() => null); // ignore: the line fails
  if (!addrs?.length)
    return cline("db-refused", false, `The database host ${at.host} did not resolve for the API.`);
  const refused: string[] = [];
  for (const addr of addrs) {
    const where = addr.includes(":") ? `[${addr}]:${at.port}` : `${addr}:${at.port}`;
    const control = await probes.connectSelf(addr, at.port, connectMs);
    if (control.kind !== "connected")
      return cline(
        "db-refused",
        false,
        `The API itself did not reach the database at ${where} (${describe(control)}), so a refusal would prove nothing.`,
      );
    const outcome = await probes.connectAs(runAs, addr, at.port, connectMs);
    if (!isFirewallRefusal(outcome))
      return cline(
        "db-refused",
        false,
        `Uid ${runAs.uid} on the database at ${where}: ${describe(outcome)}, which is not a firewall refusal.`,
      );
    refused.push(`${where} (${outcome.code})`);
  }
  return cline(
    "db-refused",
    true,
    `Uid ${runAs.uid} was refused the database at ${refused.join(", ")}.`,
  );
}

/**
 * G1: the API (4420) and pages (4430) listen on every address in the container. A run user must
 * get the firewall's answer on each of the container's IPv4 addresses, 127.0.0.1 included.
 * Nothing needs to listen: without the rule the answer would be a connection or ECONNREFUSED.
 */
export async function apiPortLine(c: LineContext, runAs: RunAs): Promise<IsolationLine<ComputerCheckId>> {
  const { probes, connectMs } = c;
  const found = await probes.localAddresses().catch(() => null); // ignore: the line fails
  if (!found)
    return cline("api-port-refused", false, "The container's addresses could not be read.");
  const addrs = [...new Set(["127.0.0.1", ...found])];
  const refused: string[] = [];
  for (const addr of addrs)
    for (const port of API_PORTS) {
      const outcome = await probes.connectAs(runAs, addr, port, connectMs);
      if (!isFirewallRefusal(outcome))
        return cline(
          "api-port-refused",
          false,
          `Uid ${runAs.uid} on ${addr}:${port}: ${describe(outcome)}, which is not a firewall refusal.`,
        );
      refused.push(`${addr}:${port}`);
    }
  return cline("api-port-refused", true, `Uid ${runAs.uid} was refused on ${refused.join(", ")}.`);
}

/**
 * G2: two levels of the data folder, /run and the harness volume, as a run user. Any regular
 * file it can open that it does not own and that is not public by design fails the line. The
 * data folder's own subfolders are tried by name, since the folder is not listable.
 */
export async function dataLine(
  c: LineContext,
  runAs: RunAs,
  co: ComputerSelfTestOptions,
): Promise<IsolationLine<ComputerCheckId>> {
  const harness = co.harnessDir ?? "/opt/polvo-harness";
  const data = path.resolve(co.dataDir);
  const roots = [data, "/run", harness];
  let walked: ReadableFiles;
  try {
    walked = await c.probes.readableFilesAs(
      runAs,
      roots,
      { [data]: [...DATA_DIR_NAMES] },
      co.walkTimeoutMs ?? 20_000,
    );
  } catch (err) {
    return cline(
      "data-not-readable",
      false,
      `The walk as uid ${runAs.uid} did not run to an answer: ${errorMessage(err)}.`,
    );
  }
  const open: ReadableFile[] = walked.found.filter((f) => !publicReadable(f.path, harness));
  if (open.length || walked.truncated) {
    const shown = open.slice(0, 5).map((f) => `${f.path} (uid ${f.uid}, ${f.mode})`);
    const more = open.length > 5 || walked.truncated ? ", and more" : "";
    return cline(
      "data-not-readable",
      false,
      `Uid ${runAs.uid} can read files it does not own: ${shown.join(", ") || "too many to list"}${more}.`,
    );
  }
  return cline(
    "data-not-readable",
    true,
    `Uid ${runAs.uid} can read no file it does not own under ${roots.join(", ")}, two levels down, beyond the known public ones (${walked.found.length}).`,
  );
}
