import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { resetNavLedger } from "../src/lib/navLedger";

import { SPACE } from "../src/mock/fixtures/ids";
import { CHAT, CHILD_CHAT } from "../src/mock/fixtures/orchestration";
import { user } from "./chat-helpers";
import { renderApp } from "./helpers";

const polvera = { spaceId: SPACE.polvera };
const path = (router: { state: { location: { pathname: string } } }) =>
  router.state.location.pathname;

describe("up from a helper's chat and its lead", () => {
  beforeEach(resetNavLedger);

  it("never cycles; it reaches the chat list (phone)", async () => {
    const u = user();
    const { router } = renderApp("/", { ...polvera, viewport: "phone" });
    await act(() => router.navigate(`/chat/${CHAT.leadSprint}`)); // push: list -> lead
    await u.click(await screen.findByRole("link", { name: /Check the sources in chapter 3/ }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHILD_CHAT.running}`));
    await u.click(await screen.findByRole("button", { name: /^Back to / })); // helper -> lead (up)
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.leadSprint}`));
    const seen: string[] = [];
    for (let i = 0; i < 6 && path(router) !== "/"; i++) {
      seen.push(path(router));
      await u.click(await screen.findByRole("button", { name: /^Back/ }));
    }
    expect(path(router)).toBe("/");
    expect(seen).not.toContain(`/chat/${CHILD_CHAT.running}`);
  });

  it("on a desktop, the parent link and Back reach the list too", async () => {
    const u = user();
    const { router } = renderApp("/", polvera);
    await act(() => router.navigate(`/chat/${CHAT.leadSprint}`));
    await u.click(await screen.findByRole("link", { name: /Check the sources in chapter 3/ }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHILD_CHAT.running}`));
    await u.click(await screen.findByTestId("parent-link"));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.leadSprint}`));
    // The lead is behind the helper's up: it was a pop or a replace, never a push.
    await act(() => router.navigate(-1));
    await waitFor(() => expect(path(router)).not.toBe(`/chat/${CHILD_CHAT.running}`));
  });

  it("browser back after up pops to the list, not to the helper (phone)", async () => {
    const u = user();
    const { router } = renderApp("/", { ...polvera, viewport: "phone" });
    await act(() => router.navigate(`/chat/${CHAT.leadSprint}`));
    await u.click(await screen.findByRole("link", { name: /Check the sources in chapter 3/ }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHILD_CHAT.running}`));
    await u.click(await screen.findByRole("button", { name: /^Back to / }));
    await waitFor(() => expect(path(router)).toBe(`/chat/${CHAT.leadSprint}`));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(path(router)).not.toBe(`/chat/${CHILD_CHAT.running}`));
    expect(path(router)).toBe("/");
  });
});
