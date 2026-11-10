import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Checkbox, ListGroup, ListRow } from "../src/index.js";

describe("ListRow / ListGroup", () => {
  it("title heading defaults to h2; headingLevel overrides it", () => {
    const { rerender } = render(<ListGroup title="Today" />);
    expect(screen.getByRole("heading", { level: 2, name: "Today" })).toBeInTheDocument();
    rerender(<ListGroup title="Today" headingLevel={3} />);
    expect(screen.getByRole("heading", { level: 3, name: "Today" })).toBeInTheDocument();
  });

  it("only rows added after the group settled get the enter animation", () => {
    const { rerender } = render(
      <ListGroup>
        <ListRow key="a" title="First" />
      </ListGroup>,
    );
    rerender(
      <ListGroup>
        <ListRow key="a" title="First" />
        <ListRow key="b" title="Second" />
      </ListGroup>,
    );
    const [first, second] = screen.getAllByRole("listitem");
    expect(first).not.toHaveClass("polvo-list-row--enter");
    expect(second).toHaveClass("polvo-list-row--enter");
  });

  it("group is a labelled section with a list of rows", () => {
    render(
      <ListGroup title="Overdue" aside="2">
        <ListRow title="Pay electricity bill" />
        <ListRow title="Call João" subtitle="Padaria Silva" />
      </ListGroup>,
    );
    const group = screen.getByRole("region", { name: "Overdue" });
    expect(group).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Padaria Silva")).toHaveClass("polvo-list-row__subtitle");
    // non-interactive rows have no button
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("whole-row action is named by the title; inner controls keep their own clicks", async () => {
    const onClick = vi.fn();
    const onCheck = vi.fn();
    const user = userEvent.setup();
    render(
      <ListGroup>
        <ListRow
          title="Order flour"
          selected
          onClick={onClick}
          leading={<Checkbox aria-label="Complete Order flour" onChange={onCheck} />}
          signals={["Fri", "High"]}
          trailing={<span>€ 12.00</span>}
        />
      </ListGroup>,
    );
    const action = screen.getByRole("button", { name: "Order flour" });
    expect(action).toHaveAttribute("aria-current", "true");
    await user.click(action);
    expect(onClick).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("checkbox", { name: "Complete Order flour" }));
    expect(onCheck).toHaveBeenCalledOnce();
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByRole("listitem")).toHaveClass("polvo-list-row--selected");
    expect(document.querySelectorAll(".polvo-list-row__signal")).toHaveLength(2);
  });

  it("completed rows and actionLabel override", () => {
    render(
      <ListGroup aria-label="Done">
        <ListRow
          title={<strong>Bake</strong>}
          completed
          actionLabel="Open Bake"
          onClick={() => {}}
        />
      </ListGroup>,
    );
    expect(screen.getByRole("button", { name: "Open Bake" })).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toHaveClass("polvo-list-row--completed");
  });
});
