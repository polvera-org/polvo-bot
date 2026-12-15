import { readFileSync } from "node:fs";
import { join } from "node:path";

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

  it("stacks rows into labelled cards on narrow screens by default", () => {
    const { container } = render(<Sample />);
    const wrap = container.querySelector(".polvo-table__scroll");
    expect(wrap).not.toHaveClass("polvo-table__scroll--scroll");
  });

  it("layout=\"scroll\" keeps the table a table and scrolls it sideways instead", () => {
    const { container } = render(
      <Table aria-label="Wide" layout="scroll">
        <TableHead>
          <TableRow>
            <TableHeaderCell>Name</TableHeaderCell>
            <TableHeaderCell>Long description of the second column</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          <TableRow>
            <TableCell>Ada</TableCell>
            <TableCell>A value far wider than a phone</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    const wrap = container.querySelector(".polvo-table__scroll");
    expect(wrap).toHaveClass("polvo-scroll", "polvo-table__scroll--scroll");
    expect(screen.getByRole("table", { name: "Wide" })).toHaveClass(
      "polvo-table",
      "polvo-table--scroll",
    );
    expect(wrap).toContainElement(screen.getByRole("columnheader", { name: "Name" }));
  });
});

/*
 * jsdom lays nothing out, so the rules that keep a wide table readable are read from the
 * stylesheet: the scroller must be bounded by its container and scroll sideways, and a cell
 * must wrap at spaces with room for a word (an empty header must not crush it to 1 character).
 */
describe("Table styles", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/components/Table/Table.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );

  /** The declarations of every rule whose selector list is exactly `selector`. */
  function rule(selector: string, source = css): string {
    const out: string[] = [];
    for (const m of source.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (m[1]!.trim().replace(/\s+/g, " ") === selector) out.push(m[2]!);
    expect(out, `no rule for ${selector}`).not.toHaveLength(0);
    return out.join("\n");
  }

  /** The declarations of every rule whose selector list names the class, alone or in a group. */
  function declsFor(className: string): string {
    const out: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = m[1]!.split(",").map((s) => s.trim());
      if (selectors.some((s) => s.split(/\s+/).includes(className))) out.push(m[2]!);
    }
    expect(out, `no rule for ${className}`).not.toHaveLength(0);
    return out.join("\n");
  }

  it("bounds the scroller by its container and scrolls it sideways", () => {
    const scroll = rule(".polvo-table__scroll");
    expect(scroll).toMatch(/max-width:\s*100%/);
    expect(scroll).toMatch(/overflow-x:\s*auto/);
  });

  it("wraps cells at spaces, never mid-word, with room for a word", () => {
    for (const className of [".polvo-table__cell", ".polvo-table__header-cell"]) {
      const decls = declsFor(className);
      expect(decls, className).toMatch(/overflow-wrap:\s*break-word/);
      expect(decls, className).toMatch(/word-break:\s*normal/);
      expect(decls, className).toMatch(/min-width:\s*\d+ch/);
    }
  });

  it("lets a long unbroken token break rather than widen the page", () => {
    const long = rule(".polvo-table__cell :where(a, code)");
    expect(long).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("aligns wrapped cells to the top in the scroll layout only", () => {
    const scroll =
      rule(".polvo-table--scroll .polvo-table__cell, .polvo-table--scroll .polvo-table__header-cell");
    expect(scroll).toMatch(/vertical-align:\s*top/);
    // nothing aligns cells outside that layout: the default stacking table keeps its own
    const plain: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = m[1]!.split(",").map((s) => s.trim());
      if (
        selectors.some(
          (s) => s.split(/\s+/).includes(".polvo-table__cell") && !s.includes("--scroll"),
        )
      )
        plain.push(m[2]!);
    }
    expect(plain.join("\n")).not.toMatch(/vertical-align/);
  });

  it("keeps the mobile card stacking only for the stacking layout", () => {
    const narrow = /@media \(max-width: 639px\)\s*\{([\s\S]*)\}\s*$/.exec(css)?.[1] ?? "";
    expect(narrow).toContain(".polvo-table__row");
    expect(narrow).toMatch(/\.polvo-table__scroll--scroll [^{}]*\.polvo-table__cell/);
    expect(narrow).toMatch(/display:\s*table/);
  });
});
