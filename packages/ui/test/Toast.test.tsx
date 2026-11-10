import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast, type ToastOptions } from "../src/index.js";

type ToastTestOptions = Omit<Partial<ToastOptions>, "title">;

function Launcher({ options }: { options?: ToastTestOptions }) {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast({ title: "Saved", ...options })}>
      Notify
    </button>
  );
}

function setup(
  options?: ToastTestOptions,
  providerProps: Partial<React.ComponentProps<typeof ToastProvider>> = {},
) {
  const user = userEvent.setup();
  render(
    <ToastProvider {...providerProps}>
      <Launcher options={options} />
    </ToastProvider>,
  );
  return { user };
}

describe("Toast", () => {
  it("throws when useToast is used outside the provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Launcher />)).toThrow(/ToastProvider/);
    spy.mockRestore();
  });

  it("renders a live region and a status toast", async () => {
    const { user } = setup();
    const region = document.querySelector(".polvo-toast__region");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveAttribute("aria-label", "Notifications");
    await user.click(screen.getByRole("button", { name: "Notify" }));
    const toast = screen.getByText("Saved").closest(".polvo-toast");
    expect(toast).toHaveClass("polvo-toast", "polvo-toast--info");
    expect(toast).toHaveAttribute("role", "status");
  });

  it("uses role=alert and the variant class for danger", async () => {
    const { user } = setup({ variant: "danger" });
    await user.click(screen.getByRole("button", { name: "Notify" }));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("polvo-toast--danger");
    expect(alert).toHaveTextContent("Saved");
  });

  it("auto-dismisses after the duration", () => {
    vi.useFakeTimers();
    try {
      render(
        <ToastProvider defaultDuration={1000}>
          <Launcher />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Notify" }));
      expect(screen.getByText("Saved")).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByText("Saved")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("dismisses manually", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Notify" }));
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("keeps sticky toasts and replaces by id", async () => {
    const { user } = setup({ duration: 0, id: "fixed" });
    await user.click(screen.getByRole("button", { name: "Notify" }));
    await user.click(screen.getByRole("button", { name: "Notify" }));
    expect(screen.getAllByText("Saved")).toHaveLength(1);
  });

  it("caps the queue at max", async () => {
    function Multi() {
      const { toast } = useToast();
      return (
        <button
          type="button"
          onClick={() => {
            toast({ title: "one", duration: 0 });
            toast({ title: "two", duration: 0 });
            toast({ title: "three", duration: 0 });
          }}
        >
          Fill
        </button>
      );
    }
    const user = userEvent.setup();
    render(
      <ToastProvider max={2}>
        <Multi />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Fill" }));
    expect(screen.queryByText("one")).toBeNull();
    expect(screen.getByText("two")).toBeInTheDocument();
    expect(screen.getByText("three")).toBeInTheDocument();
  });
});
