import {
  forwardRef,
  type HTMLAttributes,
  type ReactNode,
  type TableHTMLAttributes,
  type TdHTMLAttributes,
  type ThHTMLAttributes,
} from "react";

export type TableProps = TableHTMLAttributes<HTMLTableElement>;
export type TableHeadProps = HTMLAttributes<HTMLTableSectionElement>;
export type TableBodyProps = HTMLAttributes<HTMLTableSectionElement>;
export type TableHeaderCellProps = ThHTMLAttributes<HTMLTableCellElement>;
export interface TableCellProps extends TdHTMLAttributes<HTMLTableCellElement> {
  /** Column name shown before the value when rows stack on narrow screens (< 640px). */
  label?: string;
}

export interface TableRowProps extends HTMLAttributes<HTMLTableRowElement> {
  /** Selected/current row state. Sets `aria-selected` + `data-selected`. */
  selected?: boolean;
}

export interface TableEmptyProps extends HTMLAttributes<HTMLTableRowElement> {
  /** Number of columns the empty cell spans. */
  colSpan?: number;
  children?: ReactNode;
}

/** Semantic table wrapped in a themed `.polvo-scroll` container. */
export const Table = forwardRef<HTMLTableElement, TableProps>(function Table(
  { className, ...rest },
  ref,
) {
  return (
    <div className="polvo-table__scroll polvo-scroll">
      <table {...rest} ref={ref} className={["polvo-table", className].filter(Boolean).join(" ")} />
    </div>
  );
});

export const TableHead = forwardRef<HTMLTableSectionElement, TableHeadProps>(function TableHead(
  { className, ...rest },
  ref,
) {
  return (
    <thead
      {...rest}
      ref={ref}
      className={["polvo-table__head", className].filter(Boolean).join(" ")}
    />
  );
});

export const TableBody = forwardRef<HTMLTableSectionElement, TableBodyProps>(function TableBody(
  { className, ...rest },
  ref,
) {
  return (
    <tbody
      {...rest}
      ref={ref}
      className={["polvo-table__body", className].filter(Boolean).join(" ")}
    />
  );
});

export const TableRow = forwardRef<HTMLTableRowElement, TableRowProps>(function TableRow(
  { selected = false, className, ...rest },
  ref,
) {
  return (
    <tr
      {...rest}
      ref={ref}
      aria-selected={selected || undefined}
      data-selected={selected || undefined}
      className={["polvo-table__row", selected && "polvo-table__row--selected", className]
        .filter(Boolean)
        .join(" ")}
    />
  );
});

export const TableHeaderCell = forwardRef<HTMLTableCellElement, TableHeaderCellProps>(
  function TableHeaderCell({ scope = "col", className, ...rest }, ref) {
    return (
      <th
        {...rest}
        ref={ref}
        scope={scope}
        className={["polvo-table__header-cell", className].filter(Boolean).join(" ")}
      />
    );
  },
);

export const TableCell = forwardRef<HTMLTableCellElement, TableCellProps>(function TableCell(
  { label, className, ...rest },
  ref,
) {
  return (
    <td
      {...rest}
      ref={ref}
      data-label={label}
      className={["polvo-table__cell", className].filter(Boolean).join(" ")}
    />
  );
});

/** Empty-state row. Render inside `TableBody` with a `colSpan` matching the columns. */
export const TableEmpty = forwardRef<HTMLTableRowElement, TableEmptyProps>(function TableEmpty(
  { colSpan, className, children = "No data", ...rest },
  ref,
) {
  return (
    <tr {...rest} ref={ref} className={["polvo-table__row", className].filter(Boolean).join(" ")}>
      <td colSpan={colSpan} className="polvo-table__cell polvo-table__empty">
        {children}
      </td>
    </tr>
  );
});
