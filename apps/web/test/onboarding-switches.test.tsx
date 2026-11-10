import type { SetupStatus } from "@polvo/shared";
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { mountApp, startMockServer } from "./helpers";

// Its own file: the address-bar switches are read once per page load (one module instance).
describe("?fresh=1 (mock only)", () => {
  it("puts the demo back to a fresh install, with the machine asked for, and tidies the address", async () => {
    window.history.replaceState(null, "", "/?fresh=1&machine=none&code=1&keep=yes");
    const server = startMockServer();
    const { router } = mountApp("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/welcome"), {
      timeout: 3000,
    });
    expect(window.location.search).toBe("?keep=yes");
    const status = (await (await server.fetch("/api/setup")).json()) as SetupStatus;
    expect(status).toMatchObject({ needed: true, tokenRequired: true });
    expect(status.harnesses.every((h) => !h.installed)).toBe(true);
    window.history.replaceState(null, "", "/");
  });
});
