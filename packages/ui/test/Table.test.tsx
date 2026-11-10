import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import {
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "../src/index.js";

function Sample() {
  return (
    <Table aria-label="People">
      <TableHead>
        <TableRow>
          <TableHeaderCell>Name</TableHeaderCell>
          <TableHeaderCell>Role</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        <TableRow selected>
          <TableCell>Ada</TableCell>
          <TableCell>Engineer</TableCell>
        </TableRow>
        <TableRow>
          <TableCell>Nova</TableCell>
          <TableCell>CEO</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

describe("Table", () => {
  it("renders a semantic table inside a polvo-scroll wrapper", () => {
    const { container } = render(<Sample />);
    const table = screen.getByRole("table", { name: "People" });
    expect(table).toHaveClass("polvo-table");
    expect(container.querySelector(".polvo-table__scroll")).toHaveClass("polvo-scroll");
    expect(container.querySelector(".polvo-table__scroll")).toContainElement(table);
    expect(screen.getAllByRole("columnheader")[0]).toHaveAttribute("scope", "col");
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.getAllByRole("cell")).toHaveLength(4);
  });

  it("marks selected rows with class, aria-selected and data-selected", () => {
    render(<Sample />);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveClass("polvo-table__row--selected");
    expect(rows[0]).toHaveAttribute("aria-selected", "true");
    expect(rows[0]).toHaveAttribute("data-selected", "true");
    expect(rows[1]).not.toHaveAttribute("aria-selected");
  });

  it("renders an empty state spanning columns", () => {
    render(
      <Table aria-label="Empty">
        <TableBody>
          <TableEmpty colSpan={3}>Nothing here</TableEmpty>
        </TableBody>
      </Table>,
    );
    const cell = screen.getByText("Nothing here");
    expect(cell.tagName).toBe("TD");
    expect(cell).toHaveAttribute("colspan", "3");
    expect(cell).toHaveClass("polvo-table__empty");
  });

  it("forwards refs, className and native props", () => {
    const tableRef = createRef<HTMLTableElement>();
    const rowRef = createRef<HTMLTableRowElement>();
    render(
      <Table ref={tableRef} aria-label="T" className="mine" data-x="1">
        <TableBody>
          <TableRow ref={rowRef} className="r" id="row-1" />
        </TableBody>
      </Table>,
    );
    expect(tableRef.current).toBeInstanceOf(HTMLTableElement);
    expect(tableRef.current).toHaveClass("polvo-table", "mine");
    expect(tableRef.current).toHaveAttribute("data-x", "1");
    expect(rowRef.current).toHaveClass("polvo-table__row", "r");
    expect(rowRef.current).toHaveAttribute("id", "row-1");
  });
});
