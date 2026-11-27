// Opening the server at start (`openSandcrab`) and reading it later (`sandcrabStatus`), with a fake
// SDK client: what each failure says to check, that nothing falls back, and that a failed start
// closes the client.
import type { Capabilities, SandcrabClient } from "@sandcrab/sdk";
import { describe, expect, it } from "vitest";

import { SandcrabStartError, openSandcrab, sandcrabStatus } from "../src/index.js";

const SOCKET = "/run/sandcrab-server/server.sock";

const CAPS: Capabilities = {
  backend: "docker",
  hardware_isolated: false,
  max_mounts: 16,
  mount_identity_checked: true,
  multi_tenant_safe: false,
  nproc_scope: "host_uid",
  selftest: { age_secs: 12, ok: true, reason: null, template: "polvo" },
  supports_forwards: true,
  supports_host_dir_mounts: true,
  tree_kill: "subreaper",
};

function fakeClient(o: { caps?: Capabilities | Error; connected?: boolean } = {}) {
  const calls = { closed: 0, asked: [] as (string | undefined)[] };
  const client = {
    connected: o.connected ?? true,
    capabilities(template?: string) {
      calls.asked.push(template);
      const c = o.caps ?? CAPS;
      return c instanceof Error ? Promise.reject(c) : Promise.resolve(c);
    },
    capabilitiesSnapshot: () => ({
      backend: null,
      isolation: { ok: false, reason: "the server speaks API 2.0; this SDK needs 1.x" },
      ageMs: null,
    }),
    close() {
      calls.closed++;
      return Promise.resolve();
    },
  } as unknown as SandcrabClient;
  return { client, calls };
}

const opener = (c: SandcrabClient) => () => Promise.resolve(c);
const failing = (code: string, message: string) => () =>
  Promise.reject(Object.assign(new Error(message), { code }));

describe("openSandcrab", () => {
  it("hands back the client and the template's capabilities when the server can run polvo", async () => {
    const { client, calls } = fakeClient();
    const r = await openSandcrab({ socketPath: SOCKET, template: "polvo", connect: opener(client) });
    expect(r.client).toBe(client);
    expect(r.capabilities.backend).toBe("docker");
    expect(calls.asked).toEqual(["polvo"]);
    expect(calls.closed).toBe(0);
  });

  it("no socket: says to check the service, the mount into the container and the uid and gid", async () => {
    const err = await openSandcrab({
      socketPath: SOCKET,
      template: "polvo",
      connect: failing("ENOENT", `connect ENOENT ${SOCKET}`),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandcrabStartError);
    const m = (err as Error).message;
    expect(m).toContain(`the Sandcrab server at ${SOCKET} could not be reached`);
    expect(m).toContain("systemctl status sandcrab-server");
    expect(m).toContain("mounted into this container at the same path");
    expect(m).toContain("allow_uids");
  });

  it("refused peer: names allow_uids and the socket's group, not the service", async () => {
    const err = await openSandcrab({
      socketPath: SOCKET,
      template: "polvo",
      connect: failing("UNAUTHORIZED", "peer uid 1000 is not allowed"),
    }).catch((e: unknown) => e);
    const m = (err as Error).message;
    expect(m).toContain("The server refused this process");
    expect(m).toContain("allow_uids");
    expect(m).toContain("socket_group");
    expect(m).not.toContain("systemctl");
  });

  it("a server whose API does not fit: refused with the SDK's reason, the client closed", async () => {
    const { client, calls } = fakeClient({ connected: false });
    const err = await openSandcrab({ socketPath: SOCKET, template: "polvo", connect: opener(client) }).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toContain("this SDK needs 1.x");
    expect(calls.closed).toBe(1);
  });

  it("a missing template or one never tested: refused, naming selftest_on_start", async () => {
    const { client, calls } = fakeClient({ caps: { ...CAPS, selftest: null } });
    const err = await openSandcrab({ socketPath: SOCKET, template: "polvo", connect: opener(client) }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SandcrabStartError);
    expect((err as Error).message).toContain('no self-test result for the template "polvo"');
    expect((err as Error).message).toContain("selftest_on_start");
    expect(calls.closed).toBe(1);
  });

  it("a template error from the server: refused, naming the template and the doctor", async () => {
    const { client } = fakeClient({ caps: Object.assign(new Error("unknown template polvo"), { code: "TEMPLATE_ERROR" }) });
    const err = await openSandcrab({ socketPath: SOCKET, template: "polvo", connect: opener(client) }).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toContain('for the template "polvo" (unknown template polvo)');
    expect((err as Error).message).toContain("sandcrab doctor --server-config");
  });

  it("a self-test that failed: refused with its reason; never started on an unproven sandbox", async () => {
    const { client } = fakeClient({
      caps: { ...CAPS, selftest: { age_secs: 3, ok: false, reason: "net-external-refused failed", template: "polvo" } },
    });
    const err = await openSandcrab({ socketPath: SOCKET, template: "polvo", connect: opener(client) }).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toContain('the self-test of the Sandcrab template "polvo" did not pass: net-external-refused failed');
  });

  it("a backend with no mounts or forwards: refused", async () => {
    const { client } = fakeClient({ caps: { ...CAPS, backend: "firecracker", supports_host_dir_mounts: false } });
    const err = await openSandcrab({ socketPath: SOCKET, template: "polvo", connect: opener(client) }).catch(
      (e: unknown) => e,
    );
    expect((err as Error).message).toContain("(firecracker) cannot mount folders or forward ports");
  });

  it("a server that does not answer capabilities: refused after the timeout", async () => {
    const { client } = fakeClient();
    (client as unknown as { capabilities: () => Promise<never> }).capabilities = () => new Promise(() => {});
    const err = await openSandcrab({
      socketPath: SOCKET,
      template: "polvo",
      timeoutMs: 20,
      connect: opener(client),
    }).catch((e: unknown) => e);
    expect((err as Error).message).toContain("did not answer within 20 ms");
  });
});

describe("sandcrabStatus", () => {
  it("reachable with a passed self-test", async () => {
    const { client } = fakeClient();
    expect(await sandcrabStatus(client, { socketPath: SOCKET, template: "polvo" })).toEqual({
      socketPath: SOCKET,
      template: "polvo",
      reachable: true,
      backend: "sandcrab:docker",
      selftestOk: true,
      reason: null,
    });
  });

  it("not reachable: says so, never rejects", async () => {
    const { client } = fakeClient({ caps: new Error("not connected to the sandcrab server") });
    const s = await sandcrabStatus(client, { socketPath: SOCKET, template: "polvo" });
    expect(s).toMatchObject({ reachable: false, selftestOk: null, backend: null });
    expect(s.reason).toContain("not connected to the sandcrab server");
  });

  it("a failed self-test: reachable, not ok, with the reason", async () => {
    const { client } = fakeClient({
      caps: { ...CAPS, selftest: { age_secs: 3, ok: false, reason: "dns-refused failed", template: "polvo" } },
    });
    const s = await sandcrabStatus(client, { socketPath: SOCKET, template: "polvo" });
    expect(s).toMatchObject({ reachable: true, selftestOk: false });
    expect(s.reason).toContain("dns-refused failed");
  });
});
