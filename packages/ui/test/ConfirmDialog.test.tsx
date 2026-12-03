import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ConfirmDialog } from "../src/index.js";

describe("ConfirmDialog", () => {
  it("asks, explains, focuses Cancel and runs the verb button", async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        onClose={onClose}
        onConfirm={onConfirm}
        title="Delete this task?"
        description="This can't be undone."
        confirmLabel="Delete task"
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Delete this task?" });
    expect(dialog).toHaveAccessibleDescription("This can't be undone.");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    const confirm = screen.getByRole("button", { name: "Delete task" });
    expect(confirm).toHaveClass("polvo-button--danger", "polvo-button--solid");
    await userEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("primary tone and loading state", () => {
    render(
      <ConfirmDialog
        open
        onClose={() => undefined}
        onConfirm={() => undefined}
        title="Publish 'shop'?"
        confirmLabel="Publish"
        cancelLabel="Not now"
        tone="primary"
        loading
      />,
    );
    const confirm = screen.getByRole("button", { name: "Publish" });
    expect(confirm).toHaveClass("polvo-button--primary");
    expect(confirm).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Not now" })).toBeInTheDocument();
  });

  it("a long confirm label sits in a truncating span and keeps its whole accessible name", () => {
    const name = "Delete Review new PRs · polvera-org/polvo-bot";
    render(
      <ConfirmDialog
        open
        onClose={() => undefined}
        onConfirm={() => undefined}
        title="Delete Review new PRs · polvera-org/polvo-bot?"
        confirmLabel={name}
      />,
    );
    const confirm = screen.getByRole("button", { name });
    expect(confirm).toHaveClass("polvo-confirm__action");
    expect(confirm.querySelector(".polvo-confirm__label")).toHaveTextContent(name);
  });
});
