// A plain click on an agent in the sidebar opens the chat the owner was last active in, not the
// agent's main chat; a click with a modifier leaves the browser its link, the agent's page.
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { box } from "./chat-helpers";
import { mountApp, startMockServer } from "./helpers";

const roster = () => screen.findByRole("complementary", { name: "Agents" }, { timeout: 3000 });
const agentLink = async (name: RegExp) =>
  within(await roster()).findByRole("link", { name }, { timeout: 3000 });

function start() {
  startMockServer({ resume: false });
  setActiveSpaceId(SPACE.polvera);
}

describe("a click on an agent in the sidebar", () => {
  it("opens its most recent chat by the owner's activity, not its main chat", async () => {
    start();
    const { router } = mountApp("/");
    (await agentLink(/^Zine Editor/)).click();
    // The Zine Editor's newest chat the owner wrote in: 40 minutes ago, over the main chat's
    // answer two hours ago. Its second newest is 5 hours old.
    expect(await box()).toHaveAttribute("placeholder", "Message Zine Editor");
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${CHAT.zineCover}`));
    expect(screen.getByRole("heading", { level: 1, name: /Cover ideas for issue 3/ })).toBeInTheDocument();
  });

  it("keeps the main chat for an agent that has no other chat", async () => {
    start();
    const { router } = mountApp("/");
    (await agentLink(/^Researcher/)).click();
    expect(router.state.location.pathname).toBe(`/chat/${threadOf(AGENT.polResearch)}`);
  });

  it("a click with a modifier is the browser's: the row links to the agent's page", async () => {
    start();
    const { router } = mountApp("/");
    const link = await agentLink(/^Zine Editor/);
    expect(link).toHaveAttribute("href", `/agents/${AGENT.polZine}`);
    // The hook leaves such a click alone (no preventDefault): the browser follows the link.
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(router.state.location.pathname).toBe("/");
  });
});
