import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Checkbox,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Textarea,
  ToastProvider,
  useToast,
} from "../src/index.js";

describe("Button additions", () => {
  it("danger is subtle by default; tone=solid fills it; lg size", () => {
    render(
      <>
        <Button variant="danger">Delete</Button>
        <Button variant="danger" tone="solid" size="lg">
          Delete task
        </Button>
        <Button variant="primary" tone="solid">
          Save
        </Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Delete" })).not.toHaveClass("polvo-button--solid");
    expect(screen.getByRole("button", { name: "Delete task" })).toHaveClass(
      "polvo-button--solid",
      "polvo-button--lg",
    );
    // tone only applies to danger
    expect(screen.getByRole("button", { name: "Save" })).not.toHaveClass("polvo-button--solid");
  });

  it("renders decorative leading/trailing icons; spinner replaces the leading icon", () => {
    const { rerender } = render(
      <Button leadingIcon={<svg data-testid="lead" />} trailingIcon={<svg data-testid="trail" />}>
        New task
      </Button>,
    );
    expect(screen.getByRole("button", { name: "New task" })).toBeInTheDocument();
    expect(screen.getByTestId("lead").parentElement).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("trail")).toBeInTheDocument();
    rerender(
      <Button loading leadingIcon={<svg data-testid="lead" />}>
        New task
      </Button>,
    );
    expect(screen.queryByTestId("lead")).toBeNull();
  });
});

describe("field variants", () => {
  it("Input: ghost variant and leading icon keep the label association", () => {
    render(<Input label="Search" variant="ghost" leadingIcon={<svg data-testid="icon" />} />);
    const input = screen.getByRole("textbox", { name: "Search" });
    expect(input).toHaveClass("polvo-input--ghost", "polvo-input--with-icon");
    expect(input.parentElement).toHaveClass("polvo-input-wrap");
    expect(screen.getByTestId("icon").parentElement).toHaveAttribute("aria-hidden", "true");
  });

  it("Textarea: ghost variant", () => {
    render(<Textarea label="Notes" variant="ghost" autosize />);
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveClass(
      "polvo-textarea--ghost",
      "polvo-textarea--autosize",
    );
  });

  it("Select: ghost trigger, portaled list, check on the selected option", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <Select
        label="Status"
        variant="ghost"
        defaultValue="todo"
        options={[
          { value: "todo", label: "To do" },
          { value: "doing", label: "In progress" },
        ]}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: /Status/ });
    expect(trigger).toHaveClass("polvo-select__trigger--ghost");
    await user.click(trigger);
    const list = screen.getByRole("listbox");
    expect(container.contains(list)).toBe(false);
    expect(list.parentElement).toBe(document.body);
    const selected = within(list).getByRole("option", { name: "To do" });
    expect(selected.querySelector(".polvo-select__check")).not.toBeNull();
    expect(
      within(list).getByRole("option", { name: "In progress" }).querySelector(".polvo-select__check"),
    ).toBeNull();
    // clicking a portaled option still commits (not treated as an outside click)
    await user.click(within(list).getByRole("option", { name: "In progress" }));
    expect(trigger).toHaveTextContent("In progress");
  });
});

describe("Badge / Card / Avatar / Checkbox / Table additions", () => {
  it("Badge dot renders a decorative dot", () => {
    render(
      <Badge variant="warning" dot>
        Pending
      </Badge>,
    );
    const badge = screen.getByText("Pending");
    expect(badge).toHaveClass("polvo-badge--dot", "polvo-badge--warning");
    expect(badge.querySelector(".polvo-badge__dot")).toHaveAttribute("aria-hidden", "true");
  });

  it("Card plain variant and CardTitle heading level", () => {
    render(
      <Card variant="plain" data-testid="card">
        <CardHeader>
          <CardTitle>Business</CardTitle>
        </CardHeader>
      </Card>,
    );
    expect(screen.getByTestId("card")).toHaveClass("polvo-card--plain");
    expect(screen.getByRole("heading", { level: 3, name: "Business" })).toHaveClass(
      "polvo-card__title",
    );
  });

  it("Avatar agent kind shows the sparkle with the name; xs size", () => {
    render(<Avatar kind="agent" name="Polvo" size="xs" src="/ignored.png" />);
    const img = screen.getByRole("img", { name: "Polvo" });
    expect(img).toHaveClass("polvo-avatar__glyph");
    expect(img.parentElement).toHaveClass("polvo-avatar--agent", "polvo-avatar--xs");
    expect(document.querySelector("img")).toBeNull();
  });

  it("Checkbox circle shape", () => {
    render(<Checkbox shape="circle" aria-label="Done" />);
    expect(screen.getByRole("checkbox", { name: "Done" }).closest(".polvo-checkbox")).toHaveClass(
      "polvo-checkbox--circle",
    );
  });

  it("TableCell label becomes data-label for the stacked layout", () => {
    render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell label="Role">Owner</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getByRole("cell", { name: "Owner" })).toHaveAttribute("data-label", "Role");
  });
});

describe("Toast additions", () => {
  function Launcher({ onUndo }: { onUndo: () => void }) {
    const { toast } = useToast();
    return (
      <button
        type="button"
        onClick={() =>
          toast({
            title: "Task done",
            variant: "success",
            action: { label: "Undo", onClick: onUndo },
          })
        }
      >
        Complete
      </button>
    );
  }

  it("action runs and dismisses; variant icon is decorative", async () => {
    const onUndo = vi.fn();
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Launcher onUndo={onUndo} />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Complete" }));
    const toast = screen.getByText("Task done").closest(".polvo-toast") as HTMLElement;
    expect(toast.querySelector(".polvo-toast__icon")).toHaveAttribute("aria-hidden", "true");
    await act(async () => {
      await user.click(within(toast).getByRole("button", { name: "Undo" }));
    });
    expect(onUndo).toHaveBeenCalledOnce();
    expect(screen.queryByText("Task done")).toBeNull();
  });
});
