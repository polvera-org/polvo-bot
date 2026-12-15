// The mock's skills routes take and answer support files the way the API does (#685): `files`
// with content on create and patch, `{ path, bytes }` in every answer.
import { skillSchema } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { startMockServer } from "./helpers";

type Server = ReturnType<typeof startMockServer>;

async function call(s: Server, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await s.fetch(`/api${path}`, {
    method,
    headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
const skill = (r: { body: unknown }) => skillSchema.parse(r.body);
const all = async (s: Server) => ((await call(s, "GET", "/skills")).body as { items: unknown[] }).items.map((x) => skillSchema.parse(x));

const refs = [
  { path: "scripts/count.py", content: "print('é')\n" },
  { path: "references/style.md", content: "# Style\n" },
];
const info = [
  { path: "references/style.md", bytes: 8 },
  { path: "scripts/count.py", bytes: 12 },
];

describe("skills mock: support files", () => {
  it("every skill in the fixtures answers with files", async () => {
    const s = startMockServer();
    const items = await all(s);
    expect(items.length).toBeGreaterThan(0);
    for (const x of items) expect(Array.isArray(x.files)).toBe(true);
  });

  it("create takes files (none by default) and answers paths and sizes, sorted, never content", async () => {
    const s = startMockServer();
    const plain = await call(s, "POST", "/skills", { name: "no-files", description: "x" });
    expect(plain.status).toBe(201);
    expect(skill(plain).files).toEqual([]);
    const made = await call(s, "POST", "/skills", { name: "with-files", description: "x", files: refs });
    expect(made.status).toBe(201);
    expect(skill(made).files).toEqual(info);
    expect(JSON.stringify(made.body)).not.toContain("# Style");
    expect(skill(await call(s, "GET", `/skills/${skill(made).id}`)).files).toEqual(info);
  });

  it("patch: files alone replace the set, absent keeps it, [] clears it", async () => {
    const s = startMockServer();
    const id = skill(await call(s, "POST", "/skills", { name: "patchy", description: "x", body: "B" })).id;
    const set = skill(await call(s, "PATCH", `/skills/${id}`, { files: refs }));
    expect(set.files).toEqual(info);
    expect(set.body).toBe("B");
    expect(skill(await call(s, "PATCH", `/skills/${id}`, { body: "C" })).files).toEqual(info);
    expect(skill(await call(s, "PATCH", `/skills/${id}`, { files: [] })).files).toEqual([]);
  });

  it("refuses a bad path with a 400, as the API does", async () => {
    const s = startMockServer();
    const r = await call(s, "POST", "/skills", { name: "bad", description: "x", files: [{ path: "SKILL.md", content: "x" }] });
    expect(r.status).toBe(400);
    // The mock sends the schema's error as it is: its message lists the issues.
    expect((r.body as { error: { details: { message: string } } }).error.details.message).toContain('Support file \\"SKILL.md\\"');
  });

  it("changing a Market skill's files marks it edited since install", async () => {
    const s = startMockServer();
    const items = await all(s);
    const bundled = items.find((x) => x.isBundled && !x.editedSinceInstall)!;
    expect(bundled).toBeDefined();
    const edited = skill(await call(s, "PATCH", `/skills/${bundled.id}`, { files: refs }));
    expect(edited.editedSinceInstall).toBe(true);
  });

  it("a patch that sends a Market skill's files, body or description unchanged does not mark it edited", async () => {
    const s = startMockServer();
    const bundled = (await all(s)).find((x) => x.isBundled && !x.editedSinceInstall)!;
    // The mock keeps paths and sizes, not content: a skill with no files can be sent back exactly.
    expect(bundled.files).toEqual([]);
    const same = skill(await call(s, "PATCH", `/skills/${bundled.id}`, { files: [], body: bundled.body, description: bundled.description }));
    expect(same.editedSinceInstall).toBe(false);
    expect(skill(await call(s, "PATCH", `/skills/${bundled.id}`, { body: `${bundled.body}x` })).editedSinceInstall).toBe(true);
  });
});
