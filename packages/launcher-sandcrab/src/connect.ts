// The connection a host keeps to its Sandcrab server, opened once at start and checked before
// anything uses it, and what the host reports of the server afterwards. The host (apps/api) never
// imports the SDK: it gets the client from here. Design: docs/plans/sandcrab-adoption.design.md,
// phase 3.
import { connect, type Capabilities, type SandcrabClient } from "@sandcrab/sdk";

import { errorMessage } from "@polvo/base";

/** What a host says of its Sandcrab server: on its health surface and in `polvo verify`. */
export interface SandcrabServerStatus {
  socketPath: string;
  template: string;
  /** The server answered `capabilities` just now. */
  reachable: boolean;
  /** `sandcrab:docker`, as the launcher's capabilities name it. Null when not reachable. */
  backend: string | null;
  /** The template's last self-test passed every required line. Null: none is known. */
  selftestOk: boolean | null;
  /** Why not reachable or not passed, in a sentence. Null when both are fine. */
  reason: string | null;
}

/** The server cannot be used: what to check is in the message. */
export class SandcrabStartError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SandcrabStartError";
  }
}

export interface OpenSandcrabOptions {
  socketPath: string;
  template: string;
  /** Sent to the server, for its log. Default `polvo`. */
  clientName?: string;
  /** For the connect and the first `capabilities` each. Default 15 s. */
  timeoutMs?: number;
  /** The SDK's `connect` (tests: a fake). */
  connect?: (o: { socketPath: string; clientName: string; signal: AbortSignal }) => Promise<SandcrabClient>;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/** `p`, or a rejection naming `what` once `ms` passed. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const codeOf = (err: unknown): string | null => {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

/** What to check when the socket does not answer, by what went wrong. */
function unreachable(socketPath: string, err: unknown): SandcrabStartError {
  const code = codeOf(err);
  const why = errorMessage(err);
  const access =
    "that this process's uid is in the server's allow_uids and its gid may open the socket (socket_group, socket_mode)";
  const hint =
    code === "UNAUTHORIZED" || code === "EACCES"
      ? `The server refused this process: check ${access}.`
      : `Check that the service runs (systemctl status sandcrab-server), that the socket's folder is mounted into this container at the same path, and ${access}.`;
  return new SandcrabStartError(
    `POLVO_ISOLATION=sandcrab: the Sandcrab server at ${socketPath} could not be reached (${why}). ${hint}`,
    { cause: err },
  );
}

/**
 * Why `caps` cannot run polvo's harness runs from `template`, or null. Its self-test must have
 * passed (`selftest_on_start` runs it at every start of the server), and it must mount folders
 * and forward ports.
 */
export function capabilitiesProblem(caps: Capabilities, template: string): string | null {
  const st = caps.selftest ?? null;
  if (!st)
    return `the Sandcrab server has no self-test result for the template "${template}": the template is missing from its templates_dirs, or it is not in its selftest_on_start. Check the server's config and its journal (journalctl -u sandcrab-server).`;
  if (!st.ok)
    return `the self-test of the Sandcrab template "${template}" did not pass${st.reason ? `: ${st.reason}` : ""}. Runs are not started in a sandbox that was not proven.`;
  if (!caps.supports_host_dir_mounts || !caps.supports_forwards)
    return `the Sandcrab server's backend (${caps.backend}) cannot mount folders or forward ports, which every run needs. Use the docker backend.`;
  return null;
}

/**
 * Connects to the server and checks it can run polvo's harness runs: reachable, the template
 * known, its self-test passed, mounts and forwards supported. Rejects with `SandcrabStartError`
 * saying what to check; the client is closed then. Never falls back to anything.
 */
export async function openSandcrab(
  o: OpenSandcrabOptions,
): Promise<{ client: SandcrabClient; capabilities: Capabilities }> {
  const ms = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const open = o.connect ?? connect;
  let client: SandcrabClient;
  try {
    client = await open({
      socketPath: o.socketPath,
      clientName: o.clientName ?? "polvo",
      signal: AbortSignal.timeout(ms),
    });
  } catch (err) {
    throw unreachable(o.socketPath, err);
  }
  try {
    if (!client.connected) {
      const why = client.capabilitiesSnapshot(o.template).isolation.reason ?? "it is not connected";
      throw new SandcrabStartError(
        `POLVO_ISOLATION=sandcrab: the Sandcrab server at ${o.socketPath} cannot be used: ${why}.`,
      );
    }
    let caps: Capabilities;
    try {
      caps = await within(client.capabilities(o.template), ms, "the Sandcrab server");
    } catch (err) {
      throw new SandcrabStartError(
        `POLVO_ISOLATION=sandcrab: the Sandcrab server at ${o.socketPath} did not say what it can do for the template "${o.template}" (${errorMessage(err)}). Check that the template is installed and pinned on the server (sandcrab doctor --server-config).`,
        { cause: err },
      );
    }
    const problem = capabilitiesProblem(caps, o.template);
    if (problem) throw new SandcrabStartError(`POLVO_ISOLATION=sandcrab: ${problem}`);
    return { client, capabilities: caps };
  } catch (err) {
    await client.close().catch(() => undefined); // ignore: the start failed and says why
    throw err;
  }
}

/** The server as it answers now: reachable, and the template's self-test. Never rejects. */
export async function sandcrabStatus(
  client: Pick<SandcrabClient, "capabilities">,
  o: { socketPath: string; template: string; timeoutMs?: number },
): Promise<SandcrabServerStatus> {
  const base = { socketPath: o.socketPath, template: o.template };
  try {
    const caps = await within(
      client.capabilities(o.template),
      o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      "the Sandcrab server",
    );
    const st = caps.selftest ?? null;
    return {
      ...base,
      reachable: true,
      backend: `sandcrab:${caps.backend}`,
      selftestOk: st ? st.ok : null,
      reason: capabilitiesProblem(caps, o.template),
    };
  } catch (err) {
    return {
      ...base,
      reachable: false,
      backend: null,
      selftestOk: null,
      reason: `The Sandcrab server at ${o.socketPath} did not answer: ${errorMessage(err)}`,
    };
  }
}
