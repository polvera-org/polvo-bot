// The "Add a folder" sheet, shared by Settings › Folders and the Folders tab.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@polvo/ui";
import { describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../src/api/queryClient";
import { AddFolderSheet } from "../src/components/AddFolderSheet";
import { SPACE } from "../src/mock/fixtures/ids";
import { T, type SpaceRow } from "../src/mock/types";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";
import { MemoryRouter } from "react-router";

function open(onAdded = vi.fn(), role: "owner" | "member" = "owner") {
  const server = startMockServer();
  server.db.table<SpaceRow>(T.spaces).update(SPACE.polvera, { role });
  setActiveSpaceId(SPACE.polvera);
  const onClose = vi.fn();
  const client = createQueryClient();
  client.setDefaultOptions({
    ...client.getDefaultOptions(),
    queries: { ...client.getDefaultOptions().queries, retry: false },
  });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <AddFolderSheet open onClose={onClose} onAdded={onAdded} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { server, onClose, onAdded };
}

const add = () => userEvent.click(screen.getByRole("button", { name: "Add folder" }));

describe("AddFolderSheet", () => {
  it("adds a new empty folder and hands it to onAdded", async () => {
    const user = userEvent.setup();
    const { onAdded, onClose } = open();
    await user.type(screen.getByLabelText("Name"), "Scratch pad");
    await add();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded.mock.calls[0]![0]).toMatchObject({
      name: "Scratch pad",
      source: { kind: "path", path: "~/polvo-workspaces/scratch-pad" },
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("adds a folder that is already on the computer", async () => {
    const user = userEvent.setup();
    const { onAdded } = open();
    await user.click(screen.getByRole("radio", { name: "A folder I have" }));
    await user.type(screen.getByLabelText("Folder"), "~/work/My Site/");
    await add();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(onAdded.mock.calls[0]![0]).toMatchObject({
      name: "my-site",
      source: { kind: "path", path: "~/work/My Site/" },
    });
  });

  it("says to connect GitHub first when GitHub is not connected", async () => {
    const user = userEvent.setup();
    const { server } = open();
    await server.fetch("/api/plugins/github/demo", {
      method: "POST",
      body: JSON.stringify({ scenario: "no_token" }),
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    });
    await user.click(screen.getByRole("radio", { name: "From GitHub" }));
    expect(await screen.findByText(/Connect GitHub first/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open GitHub settings" })).toHaveAttribute(
      "href",
      "/settings/github",
    );
  });

  it("offers a member only GitHub, and the mock declines a path for them", async () => {
    const { server } = open(vi.fn(), "member");
    await waitFor(() => expect(screen.queryByRole("radio", { name: "A folder I have" })).toBeNull());
    expect(screen.queryByRole("radio", { name: "A new empty folder" })).toBeNull();
    expect(screen.getByRole("radio", { name: "From GitHub" })).toBeChecked();
    const res = await server.fetch("/api/workspaces", {
      method: "POST",
      body: JSON.stringify({ name: "x", source: { kind: "path", path: "~/x" } }),
      headers: { "x-space-id": SPACE.polvera, "content-type": "application/json" },
    });
    expect(res.status).toBe(403);
  });
});
