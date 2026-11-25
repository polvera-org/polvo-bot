import { randomUUID } from "node:crypto";

import { Redact, createServices, type SpaceRef, type ToolDef } from "@polvo/kernel";
import { createFakeServices, createTestHost, createToolContext, registerConformance, testSpace, toolConformance } from "@polvo/kernel/testing";
import { afterAll, describe, expect, it } from "vitest";

import { PAGE_TOOL_NAMES, completeOwnerPublish, pageTools, pagesHost, requestOwnerPublish } from "../src/index.js";
import { createTestPages, type TestPages } from "../src/testing.js";
import { checkoutWithSite, removeDir, siteFiles } from "./helpers.js";

// Built at collection time: the conformance suites read the tools while collecting.
const space: SpaceRef = testSpace();
const pages: TestPages = await createTestPages({ spaces: [space] });
const checkout = await checkoutWithSite();
await pages.service.deploy(space, { name: "conformance-pub", source: { kind: "directory", base: checkout, dir: ".polvo/out/site" } });
const run = () => ({ runId: randomUUID(), sessionId: randomUUID(), agentId: randomUUID(), checkoutPath: checkout, credentialIds: [] });

afterAll(async () => {
  await removeDir(checkout);
  await pages.cleanup();
});

const tool = (name: string): ToolDef => pageTools(pages.service).find((t) => t.name === name)!;

describe("tool conformance", () => {

  describe("page_deploy", () => {
    registerConformance(
      toolConformance(tool("page_deploy"), {
        input: { name: "conformance" },
        invalidInput: { name: "Not A Name" },
        context: { space, run: run() },
      }),
      it,
    );
  });

  describe("page_publish", () => {
    registerConformance(
      toolConformance(tool("page_publish"), {
        input: { name: "conformance-pub" },
        invalidInput: { name: "x", version: -1 },
        context: { space },
      }),
      it,
    );
  });

  describe("page_list", () => {
    registerConformance(
      toolConformance(tool("page_list"), {
        input: {},
        invalidInput: { extra: 1 },
        context: { space },
      }),
      it,
    );
  });
});

describe("page_deploy", () => {
  it("deploys from the run's checkout and emits a page card", async () => {
    const { ctx, emitted } = createToolContext({ space, run: run() });
    const r = await tool("page_deploy").execute({ name: "from-tool", title: "From the tool" }, ctx);
    expect(r.output).toMatchObject({ deployed: true, name: "from-tool", title: "From the tool", version: 1 });
    expect(emitted.find((e) => e.type === "card")).toMatchObject({
      card: { kind: "page", pageName: "from-tool", version: 1, previewUrl: expect.stringMatching(/\/_p\/[0-9a-f]+\/$/) },
    });
  });

  it("never hands the preview link (a bearer secret) to the model: only the card carries it", async () => {
    const { ctx, emitted } = createToolContext({ space, run: run() });
    const r = await tool("page_deploy").execute({ name: "no-token", title: "No token" }, ctx);
    const card = emitted.find((e) => e.type === "card") as { card: { previewUrl: string } };
    const token = /\/_p\/([0-9a-f]+)\//.exec(card.card.previewUrl)![1]!;
    const text = JSON.stringify(r.output);
    expect(text).not.toContain("/_p/");
    expect(text).not.toContain(token);
    expect(text).not.toMatch(/previewUrl/);
    expect((r.output as { next: string }).next).toMatch(/preview card/);

    const listed = JSON.stringify((await tool("page_list").execute({}, createToolContext({ space }).ctx)).output);
    expect(listed).not.toContain("/_p/");
    expect(listed).not.toContain(token);
  });

  it("lists every problem instead of deploying", async () => {
    const bad = await checkoutWithSite({ ...siteFiles(), "x.sh": "echo", "y.html": `<a href="javascript:x()">x</a>` });
    try {
      const { ctx } = createToolContext({ space, run: { ...run(), checkoutPath: bad } });
      const r = await tool("page_deploy").execute({ name: "broken" }, ctx);
      expect(r.output).toMatchObject({ deployed: false });
      expect((r.output as { problems: { reason: string }[] }).problems.map((p) => p.reason).sort()).toEqual(["file_type", "script_url"]);
      await expect(pages.service.get(space, "broken")).rejects.toThrow();
    } finally {
      await removeDir(bad);
    }
  });

  it("refuses without a checkout and blocks the space's secrets", async () => {
    const { ctx } = createToolContext({ space });
    await expect(tool("page_deploy").execute({ name: "nocheckout" }, ctx)).rejects.toThrow(/checkout/);

    const services = createServices();
    const fakes = createFakeServices({ into: services });
    fakes.redact.addSecret("sekrit-value-123456");
    const leaky = await checkoutWithSite({ ...siteFiles(), "index.html": siteFiles()["index.html"]!.toString().replace("Hello", "sekrit-value-123456") });
    try {
      const { ctx: c2 } = createToolContext({ space, services, run: { ...run(), checkoutPath: leaky } });
      expect(services.maybe(Redact)).toBeDefined();
      const r = await tool("page_deploy").execute({ name: "leaky" }, c2);
      expect(r.output).toMatchObject({ deployed: false, problems: [{ reason: "secret" }] });
    } finally {
      await removeDir(leaky);
    }
  });
});

describe("approval path through the kernel's fakes", () => {
  it("an agent's publish needs approval, runs once, and a denial publishes nothing", async () => {
    const fakes = createFakeServices();
    for (const t of pageTools(pages.service)) fakes.tools.add(t);
    await pages.service.deploy(space, { name: "approved", source: { kind: "directory", base: checkout, dir: ".polvo/out/site" } });
    const origin = { kind: "delegation" as const, parentRunId: randomUUID() };
    const grants = { tools: [...PAGE_TOOL_NAMES], credentials: [] };

    const asked = await fakes.tools.invoke(space, { tool: "page_publish", input: { name: "approved" }, origin, grants });
    expect(asked.status).toBe("needs_approval");
    if (asked.status !== "needs_approval") return;
    const approval = await fakes.approvals.get(space, asked.approvalId);
    expect(approval.action).toBe("Publish page");
    expect(approval.details?.find((d) => d.label === "Address")?.value).toBe(`http://127.0.0.1:4430/${space.slug}/approved/`);
    expect((await pages.service.get(space, "approved")).page.status).toBe("draft");

    await fakes.approvals.decide(space, asked.approvalId, "approve", { userId: "owner-1", via: "app" });
    const done = await fakes.tools.invoke(space, { tool: "page_publish", input: { name: "approved" }, origin, grants, approvalId: asked.approvalId });
    expect(done).toMatchObject({ status: "ok", output: { name: "approved", version: 1 } });
    expect((await pages.service.get(space, "approved")).page.status).toBe("live");
    const reused = await fakes.tools.invoke(space, { tool: "page_publish", input: { name: "approved" }, origin, grants, approvalId: asked.approvalId });
    expect(reused.status).toBe("refused");

    await pages.service.deploy(space, { name: "denied", source: { kind: "directory", base: checkout, dir: ".polvo/out/site" } });
    const ask2 = await fakes.tools.invoke(space, { tool: "page_publish", input: { name: "denied" }, origin, grants });
    if (ask2.status !== "needs_approval") throw new Error("expected an approval");
    await fakes.approvals.decide(space, ask2.approvalId, "deny", { userId: "owner-1", via: "app" });
    const r2 = await fakes.tools.invoke(space, { tool: "page_publish", input: { name: "denied" }, origin, grants, approvalId: ask2.approvalId });
    expect(r2).toMatchObject({ status: "refused", reason: "denied" });
    expect((await pages.service.get(space, "denied")).page.status).toBe("draft");
  });

  it("a blocked publish never raises an approval", async () => {
    const fakes = createFakeServices();
    for (const t of pageTools(pages.service)) fakes.tools.add(t);
    const r = await fakes.tools.invoke(space, {
      tool: "page_publish",
      input: { name: "never-deployed" },
      origin: { kind: "owner", userId: "owner-1" },
      grants: { tools: ["page_publish"], credentials: [] },
    });
    expect(r).toMatchObject({ status: "refused", reason: "blocked" });
    expect(fakes.approvals.all()).toEqual([]);
  });

  it("an agent's own publish is finished by its run, not by the owner's listener", async () => {
    const host = await createTestHost({ plugins: [], host: [pagesHost(pages.service)], space: { id: space.id, slug: space.slug, schemaName: space.schemaName } });
    try {
      for (const t of host.registry.tools()) host.fakes.tools.add(t.value);
      await pages.service.deploy(space, { name: "agent-pub", source: { kind: "directory", base: checkout, dir: ".polvo/out/site" } });
      // A chat run started by the owner calls with the owner's origin; its approval names the run.
      const call = { tool: "page_publish", input: { name: "agent-pub" }, origin: { kind: "owner" as const, userId: "owner-1" }, grants: { tools: ["page_publish"], credentials: [] } };
      const asked = await host.fakes.tools.invoke(space, call);
      if (asked.status !== "needs_approval") throw new Error(`expected an approval, got ${asked.status}`);
      const get = host.fakes.approvals.get.bind(host.fakes.approvals);
      host.fakes.approvals.get = async (s, id) => ({ ...(await get(s, id)), ...(id === asked.approvalId ? { runId: "run-1" } : {}) });
      await host.fakes.approvals.decide(space, asked.approvalId, "approve", { userId: "owner-1", via: "app" });
      for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 10));
      expect((await pages.service.get(space, "agent-pub")).page.status).not.toBe("live");
      // The agent's waiting call takes the approval and publishes.
      const done = await host.fakes.tools.invoke(space, { ...call, approvalId: asked.approvalId });
      expect(done.status).toBe("ok");
      expect((await pages.service.get(space, "agent-pub")).page.status).toBe("live");
    } finally {
      await host.dispose();
    }
  });

  it("the owner's Publish button: one approval, published when approved (host listener)", async () => {
    const host = await createTestHost({ plugins: [], host: [pagesHost(pages.service)], space: { id: space.id, slug: space.slug, schemaName: space.schemaName } });
    try {
      const registered = host.registry.tools().map((t) => t.value.name);
      expect(registered.sort()).toEqual([...PAGE_TOOL_NAMES].sort());
      for (const t of host.registry.tools()) host.fakes.tools.add(t.value);
      await pages.service.deploy(space, { name: "owner-pub", source: { kind: "directory", base: checkout, dir: ".polvo/out/site" } });

      const asked = await requestOwnerPublish(host.fakes.tools, space, { name: "owner-pub" }, "owner-1");
      if (asked.status !== "needs_approval") throw new Error(`expected an approval, got ${asked.status}`);
      await host.fakes.approvals.decide(space, asked.approvalId, "approve", { userId: "owner-1", via: "app" });
      // The listener runs on a microtask after the event.
      for (let i = 0; i < 50 && (await pages.service.get(space, "owner-pub")).page.status !== "live"; i++) await new Promise((r) => setTimeout(r, 10));
      expect((await pages.service.get(space, "owner-pub")).page.status).toBe("live");
      // The explicit completion afterwards is refused harmlessly: the approval is used.
      const late = await completeOwnerPublish(host.fakes.tools, space, { name: "owner-pub", version: 1 }, "owner-1", asked.approvalId);
      expect(late.status).toBe("refused");
    } finally {
      await host.dispose();
    }
  });
});
