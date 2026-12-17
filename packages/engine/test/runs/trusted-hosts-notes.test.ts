// A run's notes about trusted hosts (#761): when the server lists some, the run is told which
// host:port entries are open and how ssh goes through the egress proxy. Nothing when none.
import { describe, expect, it } from "vitest";

import {
  SSH_PROXY_COMMAND,
  runInstructions,
  trustedHostsLine,
} from "../../src/runs/instructions.js";

const base = {
  agent: { name: "Ada", slug: "ada", instructions: "Be brief." },
  ownerName: "Owner",
  session: { branch: "agent/fix-login" },
  workspace: { name: "polvo" },
  hasTools: true,
  memoryDir: "/data/memory/ada",
  tools: ["search_web"],
};

const TRUSTED = [
  { host: "100.101.102.103", port: 22 },
  { host: "build.example.com", port: 2222 },
  { host: "fd7a:115c:a1e0::1", port: 22 },
];

describe("trusted hosts in a run's notes", () => {
  it("name every entry, IPv6 in brackets, and give the ssh line once", () => {
    for (const computer of [true, false]) {
      const text = runInstructions({ ...base, computer, trustedHosts: TRUSTED });
      expect(text).toContain(trustedHostsLine(TRUSTED));
      expect(text.split(trustedHostsLine(TRUSTED))).toHaveLength(2);
      const line = trustedHostsLine(TRUSTED);
      expect(line).toContain("100.101.102.103:22, build.example.com:2222, [fd7a:115c:a1e0::1]:22");
      expect(line).toContain(`ssh -o 'ProxyCommand=${SSH_PROXY_COMMAND}' <user>@<host>`);
      expect(line).toContain("-p <port>");
    }
  });

  it("say nothing when the list is empty or absent: the notes are as before", () => {
    for (const computer of [true, false]) {
      const before = runInstructions({ ...base, computer });
      expect(runInstructions({ ...base, computer, trustedHosts: [] })).toBe(before);
      expect(before).not.toContain("ProxyCommand");
    }
  });

  it("the ProxyCommand fits ssh: only the %h and %p tokens, no single quote to break its quoting", () => {
    // ssh expands %-tokens in ProxyCommand and refuses unknown ones (%s, %@, ...).
    expect(SSH_PROXY_COMMAND.replaceAll("%h", "").replaceAll("%p", "")).not.toContain("%");
    expect(SSH_PROXY_COMMAND).not.toContain("'");
    expect(SSH_PROXY_COMMAND).not.toContain("\n");
    // It reads the proxy and its credentials from the run's own HTTPS_PROXY, never a copy.
    expect(SSH_PROXY_COMMAND).toContain("HTTPS_PROXY");
  });
});
