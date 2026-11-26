// A child chat its lead merged: its copy and branch are gone, and its work goes out with the lead's
// pull request. Its changes card says so and links to the lead's chat; it offers no pull request.
import type { FinalReport, SessionDto } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { UNKNOWN_AGENT } from "../src/lib/agents";
import { ChangesCard } from "../src/routes/chat/cards";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import { newRunView, type RunView } from "../src/routes/chat/run";

const LEAD = "00000000-0000-4000-8000-0000000000aa";

const session = {
  id: "00000000-0000-4000-8000-000000000001",
  changes: "committed",
  canOpenPr: true,
  prUrl: null,
} as SessionDto;

const run: RunView = {
  ...newRunView("00000000-0000-4000-8000-000000000002", "succeeded"),
  report: {
    files: [{ path: "src/a.ts", status: "modified", additions: 3, deletions: 1, hidden: false }],
  } as FinalReport,
};

function card(over: Partial<ChatEnv>) {
  const env: ChatEnv = {
    threadId: "00000000-0000-4000-8000-000000000003",
    agent: UNKNOWN_AGENT,
    asker: null,
    lookOf: () => UNKNOWN_AGENT,
    session,
    workspaceName: "book",
    readOnly: false,
    thinksWith: (h, m) => `${h} ${m}`,
    openModel: null,
    say: null,
    ...over,
  };
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <ChatEnvContext.Provider value={env}>
            <ChangesCard run={run} actionable />
          </ChatEnvContext.Provider>
        ),
      },
      { path: "/chat/:id", element: <p>Lead chat</p> },
    ],
    { initialEntries: ["/"] },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return within(screen.getByTestId("changes-card"));
}

describe("a merged child's changes card", () => {
  it("says the work went into the lead's chat, links there, and offers no pull request", () => {
    const c = card({ mergedInto: { threadId: LEAD, title: "Chapter 4 sprint" } });
    expect(
      c.getByText("Merged into Chapter 4 sprint. It goes out with that chat's pull request."),
    ).toBeInTheDocument();
    expect(c.getByRole("link", { name: /Open Chapter 4 sprint/ })).toHaveAttribute(
      "href",
      `/chat/${LEAD}`,
    );
    expect(c.queryByRole("button", { name: "Open a pull request" })).toBeNull();
    expect(c.queryByText(/^Kept\./)).toBeNull();
  });

  it("is the plain record of the files for a chat that was not merged, with nothing to answer", () => {
    const c = card({ mergedInto: null });
    expect(c.getByRole("list")).toHaveTextContent("src/a.ts");
    expect(c.queryByText(/^Kept\./)).toBeNull();
    expect(c.queryByText(/Merged into/)).toBeNull();
    expect(c.queryAllByRole("button")).toHaveLength(0);
    expect(c.queryAllByRole("link")).toHaveLength(0);
  });
});
