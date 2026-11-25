/**
 * End to end, as an agent and the owner would do it:
 * `polvo-site new` + `build` + `package` in a temp checkout (no install, nothing fetched) →
 * `page_deploy` from the run's checkout → `page_publish` through an approval →
 * the page and its assets over HTTP from the pages listener on a random port.
 *
 * Memory repo: the tool records the run and session ids, which reference real rows in
 * Postgres; the Postgres path is covered by service.test.ts.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import type { SpaceRef } from "@polvo/kernel";
import { createFakeServices, createToolContext, testSpace } from "@polvo/kernel/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPagesServer, pageTools, PAGE_TOOL_NAMES, type PagesServer } from "../src/index.js";
import { createTestPages, type TestPages } from "../src/testing.js";
import { loopbackReachable } from "../../../vitest.shared.js";
import { removeDir, tempDir } from "./helpers.js";

const run = promisify(execFile);
const LOOPBACK = await loopbackReachable();
const BIN = join(dirname(createRequire(import.meta.url).resolve("@polvo/site-kit")), "../bin/polvo-site.mjs");

let space: SpaceRef;
let pages: TestPages;
let server: PagesServer;
let base: string;
let checkout: string;

/** The CLI as an agent runs it: a child process in the checkout, network proxies pointed nowhere. */
async function polvoSite(...args: string[]) {
  const env = { PATH: process.env.PATH ?? "", HOME: checkout, HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_COLOR: "1" };
  return run(process.execPath, [BIN, ...args], { cwd: checkout, env, timeout: 120_000 });
}

beforeAll(async () => {
  space = testSpace();
  pages = await createTestPages({ spaces: [space] });
  server = createPagesServer({ service: pages.service, verifySession: (req) => Promise.resolve(req.headers.cookie === "session=owner") });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  checkout = await tempDir("e2e-checkout-");
}, 60_000);

afterAll(async () => {
  await server?.close();
  await removeDir(checkout);
  await pages?.cleanup();
});

describe("site to live page", () => {
  it("scaffolds, builds and packages offline in a bare checkout", async () => {
    const made = await polvoSite("new", "--name", "launch", "--title", "Launch day");
    expect(made.stdout).toContain("Created the site");
    const built = await polvoSite("build");
    expect(built.stdout).toMatch(/Built \d+ page\(s\)/);
    const html = await readFile(join(checkout, ".polvo/out/site/index.html"), "utf8");
    expect(html).toContain("<title>Home | Launch day</title>");
    expect(html).not.toMatch(/(?:href|src)="\/(?!\/)/);
    const packed = JSON.parse((await polvoSite("package")).stdout.trim()) as { file: string; bytes: number };
    expect(packed.bytes).toBeGreaterThan(0);
  }, 120_000);

  it.skipIf(!LOOPBACK)("deploys with the tool, publishes through an approval and serves it", async () => {
    const fakes = createFakeServices();
    for (const t of pageTools(pages.service)) fakes.tools.add(t);
    const runRef = { runId: randomUUID(), sessionId: randomUUID(), agentId: randomUUID(), checkoutPath: checkout, credentialIds: [] };
    const { ctx, emitted } = createToolContext({ space, run: runRef, services: fakes.services });
    const deployTool = pageTools(pages.service).find((t) => t.name === "page_deploy")!;
    const deployed = await deployTool.execute({ name: "launch", title: "Launch day" }, ctx);
    expect(deployed.output, JSON.stringify(deployed.output)).toMatchObject({ deployed: true, version: 1 });
    // The preview link reaches the owner through the card only, never the model.
    const card = emitted.find((e) => e.type === "card") as { card: { previewUrl: string } } | undefined;
    const previewUrl = card!.card.previewUrl;

    // The packaged archive takes the upload path and gives the same content.
    const archived = await pages.service.deploy(space, { name: "launch", source: { kind: "archive", stream: createReadStream(join(checkout, ".polvo/out/site.tar.gz")) } });
    expect(archived.deployment.version).toBe(2);
    expect(archived.deployment.checksum).toBe((await pages.service.get(space, "launch")).deployments[1]!.checksum);

    const origin = { kind: "delegation" as const, parentRunId: runRef.runId };
    const grants = { tools: [...PAGE_TOOL_NAMES], credentials: [] };
    const asked = await fakes.tools.invoke(space, { tool: "page_publish", input: { name: "launch", version: 1 }, origin, grants });
    if (asked.status !== "needs_approval") throw new Error(`expected an approval, got ${asked.status}`);
    await fakes.approvals.decide(space, asked.approvalId, "approve", { userId: "owner-1", via: "app" });
    const done = await fakes.tools.invoke(space, { tool: "page_publish", input: { name: "launch", version: 1 }, origin, grants, approvalId: asked.approvalId });
    expect(done).toMatchObject({ status: "ok", output: { liveUrl: `http://127.0.0.1:4430/${space.slug}/launch/` } });

    // Over HTTP. The live entry needs the owner's session, then redirects under a token.
    expect((await fetch(`${base}/${space.slug}/launch/`, { redirect: "manual" })).status).toBe(401);
    const entry = await fetch(`${base}/${space.slug}/launch/`, { redirect: "manual", headers: { cookie: "session=owner" } });
    expect(entry.status).toBe(302);
    const page = await fetch(new URL(entry.headers.get("location")!, base));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("sandbox");
    const html = await page.text();
    expect(html).toContain("Launch day");

    const css = /<link[^>]+href="([^"]+\.css)"/.exec(html)?.[1];
    expect(css).toBeDefined();
    const cssRes = await fetch(new URL(css!, page.url));
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toBe("text/css; charset=utf-8");
    const cssText = await cssRes.text();
    const font = /url\(([^)]+\.woff2)\)/.exec(cssText)?.[1]?.replace(/^["']|["']$/g, "");
    expect(font).toBeDefined();
    const fontRes = await fetch(new URL(font!, cssRes.url));
    expect(fontRes.status).toBe(200);
    expect(fontRes.headers.get("content-type")).toBe("font/woff2");

    // The preview from the deploy serves the same version, without a session.
    const preview = await fetch(previewUrl.replace("http://127.0.0.1:4430", base));
    expect(preview.status).toBe(200);
    expect(await preview.text()).toBe(html);
  }, 60_000);
});
