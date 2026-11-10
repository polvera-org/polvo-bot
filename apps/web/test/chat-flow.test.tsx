import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SPACE } from "../src/mock/fixtures/ids";
import { mountApp, renderApp } from "./helpers";

/**
 * Chat end to end on the mock: pick an agent, send, watch the streamed reply with tool steps and
 * an approval, then "reload" (fresh query cache, same mock data) and see the transcript replayed.
 */
describe("chat on the mock", () => {
  it("sends, streams, approves, and replays after reload", async () => {
    const user = userEvent.setup();
    const { router, unmount } = renderApp("/", { spaceId: SPACE.polvera });

    const box = await screen.findByRole("textbox", { name: "Message" }, { timeout: 3000 });
    await waitFor(() => expect(box).toBeEnabled());
    // Pick the second agent from the picker.
    const picker = screen.getByRole("combobox", { name: "Agent" });
    await user.click(picker);
    const options = await screen.findAllByRole("option");
    expect(options.length).toBeGreaterThan(1);
    const second = options[1]!.textContent ?? "";
    await user.click(options[1]!);
    await waitFor(() => expect(picker).toHaveTextContent(second));

    await user.type(box, "Install the dependencies and run the test suite");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/chat\//), {
      timeout: 3000,
    });
    expect(
      await screen.findByText("Install the dependencies and run the test suite"),
    ).toBeInTheDocument();

    const card = await screen.findByTestId("approval-card", {}, { timeout: 5000 });
    expect(screen.getAllByTestId("tool-line").length).toBeGreaterThan(0);
    await user.click(within(card).getByRole("button", { name: "Approve" }));

    await screen.findByText(/finished cleanly/, {}, { timeout: 5000 });
    // Run over: the live turn folds into history.
    await waitFor(() => expect(screen.queryByTestId("live-run")).toBeNull(), { timeout: 5000 });
    const path = router.state.location.pathname;
    unmount();

    mountApp(path);
    expect(await screen.findByText(/finished cleanly/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByTestId("approval-card")).toHaveTextContent(/approved/i);
    expect(screen.getAllByTestId("tool-line").length).toBeGreaterThanOrEqual(2);
  });
});
