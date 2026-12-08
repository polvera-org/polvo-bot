// The mock's pictures an agent read (#343): its Builder looked at a screenshot, then at five, and
// the mock answers `GET /runs/:id/image` as the API does (a picture of the run, or 404).
import { runImageType } from "@polvo/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createMockServer, type MockServer } from "../src/mock";
import { rid } from "../src/mock/fixtures/chat";
import { SPACE } from "../src/mock/fixtures/ids";
import { pickScript } from "../src/mock/scripts";
import { T, type EventRow } from "../src/mock/types";

let server: MockServer;
afterEach(() => server?.dispose());

const start = () => (server = createMockServer({ storage: null, latency: [0, 0], pace: 0 }));
const image = (runId: string, path: string, space: string | null = SPACE.mavu) =>
  server.fetch(`/api/runs/${runId}/image?path=${encodeURIComponent(path)}`, {
    headers: space ? { "x-space-id": space } : {},
  });

/** The pictures a fixture run read, in order. */
function readPictures(runId: string): string[] {
  const events = server.db
    .table<EventRow>(T.events)
    .all()
    .map((r) => r.event)
    .filter((e) => e.runId === runId);
  return events.flatMap((e) =>
    e.type === "tool.started" && e.kind === "read" && typeof (e.input as { file_path?: unknown }).file_path === "string"
      ? [(e.input as { file_path: string }).file_path].filter((p) => runImageType(p) !== null)
      : [],
  );
}

describe("mock pictures an agent read", () => {
  it("picks the scripts by their words", () => {
    const opts = { hasWorkspace: true, hasDelegate: false };
    expect(pickScript("Take a screenshot of the history screen", opts)).toBe("screenshot");
    expect(pickScript("Show me screenshots of every screen", opts)).toBe("screenshots");
  });

  it("has the Builder read one screenshot, then five in a row", () => {
    start();
    expect(readPictures(rid(301, 1))).toHaveLength(1);
    expect(readPictures(rid(301, 2))).toHaveLength(5);
  });

  it("serves each picture of the run as an image, and nothing else", async () => {
    start();
    const [first] = readPictures(rid(301, 2));
    const res = await image(rid(301, 2), first!);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toMatch(/^<svg /);

    expect((await image(rid(301, 2), "src/history.tsx")).status).toBe(404);
    expect((await image("00000000-0000-4000-8000-000000000999", first!)).status).toBe(404);
    // Another space's run is not there.
    expect((await image(rid(301, 2), first!, SPACE.polvera)).status).toBe(404);
  });

  it("refuses a picture whose read failed or never finished, as the API does", async () => {
    start();
    const runId = rid(301, 2);
    const events = server.db.table<EventRow>(T.events);
    const at = "2026-01-01T00:00:00.000Z";
    const read = (toolCallId: string, path: string, seq: number) =>
      events.insert({
        id: `${runId}:${toolCallId}:started`,
        spaceId: SPACE.mavu,
        event: { runId, seq, at, type: "tool.started", toolCallId, name: "Read", origin: "harness", summary: "Read", kind: "read", input: { file_path: path } },
      });
    read("failed-read", "/work/mavu-app/screenshots/failed.png", 9001);
    events.insert({
      id: `${runId}:failed-read:finished`,
      spaceId: SPACE.mavu,
      event: { runId, seq: 9002, at, type: "tool.finished", toolCallId: "failed-read", name: "Read", ok: false },
    });
    read("open-read", "/work/mavu-app/screenshots/open.png", 9003);
    expect((await image(runId, "/work/mavu-app/screenshots/failed.png")).status).toBe(404);
    expect((await image(runId, "/work/mavu-app/screenshots/open.png")).status).toBe(404);
  });
});
