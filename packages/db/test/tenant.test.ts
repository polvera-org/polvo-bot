import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import {
  enterEmptyTenant,
  getTenant,
  requireTenant,
  runWithTenant,
  SCHEMA_NAME_RE,
  schemaNameForSpace,
  setTenant,
  tenantFor,
  TenantContextError,
} from "../src/index.js";

const ctxFor = () => tenantFor(randomUUID());

describe("schemaNameForSpace", () => {
  it("derives space_<32 hex> and matches the regex", () => {
    const id = randomUUID();
    const name = schemaNameForSpace(id);
    expect(name).toBe(`space_${id.replace(/-/g, "")}`);
    expect(SCHEMA_NAME_RE.test(name)).toBe(true);
  });
  it("rejects non-uuid input", () => {
    expect(() => schemaNameForSpace('x"; DROP SCHEMA public; --')).toThrow();
    expect(() => schemaNameForSpace("abc")).toThrow();
  });
});

describe("AsyncLocalStorage tenant context", () => {
  it("requireTenant throws TenantContextError with no context", () => {
    expect(() => requireTenant()).toThrow(TenantContextError);
    expect(getTenant()).toBeUndefined();
  });

  it("concurrent runWithTenant calls do not bleed", async () => {
    const ctxs = Array.from({ length: 25 }, ctxFor);
    const seen = await Promise.all(
      ctxs.map((ctx, i) =>
        runWithTenant(ctx, async () => {
          await sleep((i * 7) % 11);
          const a = requireTenant().schemaName;
          await Promise.resolve();
          await sleep((i * 3) % 5);
          return [a, requireTenant().schemaName] as const;
        }),
      ),
    );
    seen.forEach(([a, b], i) => {
      expect(a).toBe(ctxs[i]!.schemaName);
      expect(b).toBe(ctxs[i]!.schemaName);
    });
    expect(getTenant()).toBeUndefined();
  });

  it("empty context entered before the first await is filled in place", async () => {
    const target = ctxFor();
    const request = async (ctx: ReturnType<typeof ctxFor>): Promise<string> => {
      const live = enterEmptyTenant();
      expect(() => requireTenant()).toThrow(TenantContextError);
      await sleep(5);
      expect(setTenant(ctx)).toBe(live);
      await sleep(5);
      return requireTenant().schemaName;
    };
    const [a, b] = await Promise.all([
      Promise.resolve().then(() => request(target)),
      Promise.resolve().then(() => request(ctxFor())),
    ]);
    expect(a).toBe(target.schemaName);
    expect(b).not.toBe(a);
  });

  it("setTenant rejects malicious schema names and a missing context", async () => {
    expect(() => setTenant(ctxFor())).toThrow(TenantContextError);
    await Promise.resolve().then(() => {
      enterEmptyTenant();
      expect(() => setTenant({ spaceId: "x", schemaName: 'space_x"; DROP' })).toThrow(
        /invalid tenant schema name/,
      );
    });
  });
});
