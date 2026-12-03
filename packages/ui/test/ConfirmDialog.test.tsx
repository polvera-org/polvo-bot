import { readFileSync } from "node:fs";
import { join } from "node:path";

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
    // The label is the button's last cell, after any spinner, so it is what shrinks.
    expect(confirm.lastElementChild).toHaveClass("polvo-confirm__label");
    expect(confirm.lastElementChild).toHaveTextContent(name);
  });

  describe("stylesheet", () => {
    // jsdom does no layout: assert the rules that make the label shrink and the title wrap.
    const cssOf = (file: string) =>
      readFileSync(join(import.meta.dirname, "../src/components", file), "utf8").replace(
        /\/\*[\s\S]*?\*\//g,
        "",
      );
    const declsIn = (css: string) => (sel: string) => {
      const out = new Map<string, string>();
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (m[1]!.trim().replace(/\s+/g, " ") !== sel) continue;
        for (const d of m[2]!.split(";")) {
          const i = d.indexOf(":");
          if (i > 0) out.set(d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s+/g, " "));
        }
      }
      return out;
    };
    const dialog = declsIn(cssOf("Dialog/Dialog.css"));
    const button = declsIn(cssOf("Button/Button.css"));

    it("lets the confirm button shrink inside the dialog", () => {
      const action = dialog(".polvo-confirm__action");
      expect(action.get("min-width")).toBe("0");
      expect(action.get("max-width")).toBe("100%");
    });

    it("cuts a long confirm label with an ellipsis on one line", () => {
      const label = dialog(".polvo-confirm__label");
      expect(label.get("min-width")).toBe("0");
      expect(label.get("overflow")).toBe("hidden");
      expect(label.get("text-overflow")).toBe("ellipsis");
      // The label inherits the button's nowrap; without it the text would wrap, not truncate.
      expect(button(".polvo-button").get("white-space")).toBe("nowrap");
    });

    it("wraps a long unbroken name in the title", () => {
      expect(dialog(".polvo-dialog__title").get("overflow-wrap")).toBe("anywhere");
    });
  });
});
