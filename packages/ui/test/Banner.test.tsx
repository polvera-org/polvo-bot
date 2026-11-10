import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Banner, Button } from "../src/index.js";

describe("Banner", () => {
  it("danger is an alert with title, text and action", () => {
    render(
      <Banner
        tone="danger"
        title="Couldn't load your tasks."
        action={<Button size="sm">Try again</Button>}
      >
        Check your connection.
      </Banner>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("polvo-banner--danger");
    expect(alert).toHaveTextContent("Couldn't load your tasks.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("info is a status; dismiss button calls onDismiss", async () => {
    const onDismiss = vi.fn();
    render(
      <Banner title="Heads up" onDismiss={onDismiss}>
        Info
      </Banner>,
    );
    expect(screen.getByRole("status")).toHaveClass("polvo-banner--info");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
