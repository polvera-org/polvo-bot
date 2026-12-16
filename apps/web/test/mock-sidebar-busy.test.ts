import type { ThreadDto } from "@polvo/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MockServer } from "../src/mock";
import { AGENT, SPACE } from "../src/mock/fixtures/ids";
import { T, type RunRow, type SessionRow } from "../src/mock/types";
import { startMockServer } from "./helpers";

/*
 * The mock's sidebar list keeps the API's rule (#486): per agent the five other chats the owner
 * last wrote in, plus any other chat that is busy, so a busy agent never reads idle on its row or
 * its Home face because its working chat fell out of the five.
 */

const space = SPACE.polvera;
const agentId = AGENT.polResearch;
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

async function json<R>(server: MockServer, path: string, init?: RequestInit): Promise<R> {
  const res = await server.fetch(`/api${path}`, {
    ...init,
    headers: { "content-type": "application/json", "x-space-id": space },
  });
  expect(res.ok, `${init?.method ?? "GET"} ${path}: ${res.status}`).toBe(true);
  return (await res.json()) as R;
}

/** A new chat of the agent, with one owner message whose run has ended. */
async function chatWithMessage(server: MockServer, title: string): Promise<ThreadDto> {
  const made = await json<ThreadDto>(server, `/agents/${agentId}/threads`, {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  await json(server, `/threads/${made.id}/messages`, {
    method: "POST",
    body: JSON.stringify({ text: `hello from ${title}` }),
  });
  await vi.waitFor(async () => {
    expect((await json<ThreadDto>(server, `/threads/${made.id}`)).state).toBe("idle");
  });
  await tick();
  return made;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the mock's sidebar list", () => {
  it("lists a busy chat even when the owner wrote in five newer ones (#486)", async () => {
    const server = startMockServer();
    // The owner wrote in the loop chat first, then in five more: it ranks sixth.
    const loop = await chatWithMessage(server, "Work loop");
    for (let i = 0; i < 5; i++) await chatWithMessage(server, `Newer ${i}`);
    const list = async () =>
      (await json<{ items: ThreadDto[] }>(server, "/threads")).items.filter(
        (t) => t.agentId === agentId && t.isDefault === false,
      );
    expect((await list()).map((t) => t.id)).not.toContain(loop.id);

    // Its agent picks it up again (a run started by the lead's own work, not by the owner).
    const sessions = new Set(
      server.db
        .table<SessionRow>(T.sessions)
        .where((s) => s.threadId === loop.id)
        .map((s) => s.id),
    );
    const runs = server.db.table<RunRow>(T.runs);
    const last = runs
      .where((r) => sessions.has(r.sessionId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!;
    runs.update(last.id, { status: "running", finishedAt: null });

    const mine = await list();
    expect(mine.filter((t) => t.title.startsWith("Newer"))).toHaveLength(5);
    expect(mine.find((t) => t.id === loop.id)?.state).toBe("working");
    server.dispose();
  });
});
