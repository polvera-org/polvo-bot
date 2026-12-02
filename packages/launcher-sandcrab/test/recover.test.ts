// recoverSandboxes (recover.ts): this owner's sandboxes, listed by label and destroyed. No
// Sandcrab server: a client that answers from a list.
import type { SandboxInfo, SandcrabClient } from "@sandcrab/sdk";
import { describe, expect, it } from "vitest";

import { recoverSandboxes } from "../src/index.js";

const info = (id: string, labels: Record<string, string>) => ({ sandbox_id: id, labels }) as SandboxInfo;

function fakeClient(found: SandboxInfo[], failing: string[] = []) {
  const asked: unknown[] = [];
  const destroyed: string[] = [];
  const client: Pick<SandcrabClient, "listSandboxes" | "sandbox"> = {
    listSandboxes(filter) {
      asked.push(filter);
      return Promise.resolve(found);
    },
    sandbox: (id) =>
      ({
        destroy() {
          if (failing.includes(id)) return Promise.reject(new Error("server says no"));
          destroyed.push(id);
          return Promise.resolve(true);
        },
      }) as ReturnType<SandcrabClient["sandbox"]>,
  };
  return { client, asked, destroyed };
}

describe("recoverSandboxes", () => {
  it("lists by the owner label, made before the given time, destroys each and names the runs", async () => {
    const before = new Date("2026-11-27T10:00:00Z");
    const { client, asked, destroyed } = fakeClient([
      info("sb1", { "polvo.owner": "i", "polvo.label": "run:r1", "polvo.run": "r1" }),
      info("sb2", { "polvo.owner": "i", "polvo.label": "pool" }),
    ]);
    const r = await recoverSandboxes(client, { owner: "i", before });
    expect(asked).toEqual([{ labels: { "polvo.owner": "i" }, createdBefore: before }]);
    expect(destroyed.sort()).toEqual(["sb1", "sb2"]);
    expect(r).toEqual({ found: 2, destroyed: 2, remaining: [], runs: ["r1"] });
  });

  it("counts a failed destroy as remaining", async () => {
    const { client } = fakeClient([info("sb1", { "polvo.owner": "i" })], ["sb1"]);
    expect(await recoverSandboxes(client, { owner: "i" })).toEqual({ found: 1, destroyed: 0, remaining: ["sb1"], runs: [] });
  });

  it("rejects when the list cannot be had", async () => {
    const client = {
      listSandboxes: () => Promise.reject(new Error("not connected")),
      sandbox: () => {
        throw new Error("unused");
      },
    };
    await expect(recoverSandboxes(client, { owner: "i" })).rejects.toThrow("not connected");
  });
});
