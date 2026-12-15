import { describe, expect, it } from "vitest";

import {
  STATIC_FOLDER_ID_RE,
  ServiceTaken,
  createServices,
  staticFolderKey,
} from "../src/index.js";

describe("the static folders point", () => {
  it("finds the folder a plugin provides under its id, and nothing under another id", () => {
    const services = createServices();
    services.provide(staticFolderKey("site"), { root: "/srv/site" });
    expect(services.maybe(staticFolderKey("site"))).toEqual({ root: "/srv/site" });
    expect(services.maybe(staticFolderKey("other"))).toBeUndefined();
  });

  it("gives one id to one provider, and frees it when the provider lets go", async () => {
    const services = createServices();
    const held = services.provide(staticFolderKey("site"), { root: "/a" });
    expect(() => services.provide(staticFolderKey("site"), { root: "/b" })).toThrow(ServiceTaken);
    await held.dispose();
    expect(services.maybe(staticFolderKey("site"))).toBeUndefined();
  });

  it("takes only lower-case slugs as ids, so an id is always one safe URL segment", () => {
    for (const ok of ["site", "my-site", "a1", "0"])
      expect(STATIC_FOLDER_ID_RE.test(ok)).toBe(true);
    for (const bad of ["", "-a", "A", "a/b", "..", ".", "a.b", "a b", "a%2f", `a${"b".repeat(63)}`])
      expect(() => staticFolderKey(bad)).toThrow(/static folder id/);
  });
});
