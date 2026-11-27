import {
  useEffect,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { cx } from "../../internal/cx.js";
import { CheckIcon, MagnifyingGlassIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";
import { Input } from "../Input/index.js";
import type { SelectOption } from "./options.js";

/** One row of the list: the icon, the label (and its description), a check when selected. */
function OptionRow({
  option: o,
  id,
  selected,
  active,
  onActive,
  onPick,
}: {
  option: SelectOption;
  id: string;
  selected: boolean;
  active: boolean;
  onActive: () => void;
  onPick: () => void;
}) {
  const described = o.description ? `${id}-description` : undefined;
  return (
    <li
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={o.disabled || undefined}
      aria-labelledby={described ? `${id}-label` : undefined}
      aria-describedby={described}
      data-active={active || undefined}
      className="polvo-select__option"
      onMouseEnter={() => !o.disabled && onActive()}
      onClick={onPick}
    >
      {o.icon != null && (
        <span className="polvo-select__icon" aria-hidden="true">
          {o.icon}
        </span>
      )}
      {described ? (
        <span className="polvo-select__option-text">
          <span id={`${id}-label`} className="polvo-select__option-label">
            {o.label}
          </span>
          <span id={described} className="polvo-select__option-description">
            {o.description}
          </span>
        </span>
      ) : (
        <span className="polvo-select__option-label">{o.label}</span>
      )}
      {selected ? (
        <span className="polvo-select__check" aria-hidden="true">
          <Icon icon={CheckIcon} />
        </span>
      ) : null}
    </li>
  );
}

export interface SelectPopupProps {
  searchable: boolean;
  listId: string;
  optionId: (i: number) => string;
  /** The field's label element id, when it has a label; else `ariaLabel` names the list. */
  labelledBy: string | undefined;
  ariaLabel: string | undefined;
  /** What the list shows; `active` and `selected` index it. */
  shown: readonly SelectOption[];
  active: number;
  selected: number;
  placement: string;
  style: CSSProperties | undefined;
  /** The floating element: the list itself, or the box holding the search and the list. */
  popRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLUListElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  searchLabel?: string;
  searchPlaceholder?: string;
  noMatches?: ReactNode;
  onActive: (i: number) => void;
  onPick: (i: number) => void;
  onSearch: (text: string) => void;
  onSearchKey: (e: KeyboardEvent<HTMLElement>) => void;
}

/**
 * What opens under the trigger: the list of options, and for a searchable select the search field
 * over it (with a line when nothing matches). Portaled by the select.
 */
export function SelectPopup({
  searchable,
  listId,
  optionId,
  labelledBy,
  ariaLabel,
  shown,
  active,
  selected,
  placement,
  style,
  popRef,
  listRef,
  searchRef,
  query,
  searchLabel = "Search",
  searchPlaceholder = "Search…",
  noMatches = "Nothing matches.",
  onActive,
  onPick,
  onSearch,
  onSearchKey,
}: SelectPopupProps) {
  const listbox = (
    <ul
      ref={(el) => {
        listRef.current = el;
        if (!searchable) popRef.current = el;
      }}
      id={listId}
      role="listbox"
      tabIndex={-1}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      className={cx(searchable ? "polvo-select__options" : "polvo-select__list", "polvo-scroll")}
      data-placement={searchable ? undefined : placement}
      style={searchable ? undefined : style}
      // keep focus on the trigger (or the search field) while interacting with the list
      onMouseDown={(e) => e.preventDefault()}
    >
      {shown.map((o, i) => (
        <OptionRow
          key={o.value}
          option={o}
          id={optionId(i)}
          selected={i === selected}
          active={i === active}
          onActive={() => onActive(i)}
          onPick={() => onPick(i)}
        />
      ))}
    </ul>
  );
  if (!searchable) return listbox;
  return (
    <div
      ref={(el) => {
        popRef.current = el;
      }}
      className="polvo-select__list polvo-select__list--search"
      data-placement={placement}
      style={style}
    >
      <div className="polvo-select__search">
        <Input
          ref={searchRef}
          type="text"
          aria-label={searchLabel}
          placeholder={searchPlaceholder}
          autoComplete="off"
          spellCheck={false}
          leadingIcon={<Icon icon={MagnifyingGlassIcon} />}
          value={query}
          aria-controls={listId}
          aria-activedescendant={active >= 0 && shown[active] ? optionId(active) : undefined}
          onChange={(e) => onSearch(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </div>
      {listbox}
      {shown.length === 0 ? (
        <p className="polvo-select__empty" role="status">
          {noMatches}
        </p>
      ) : null}
    </div>
  );
}

/**
 * While the list is open: a press outside the select and its list closes it (the list is
 * portaled, so it is checked on its own), a searchable list takes the focus into its search field,
 * and the highlighted option is kept in view.
 */
export function usePopupEffects({
  open,
  searchable,
  active,
  rootRef,
  popRef,
  listRef,
  searchRef,
  setOpen,
}: {
  open: boolean;
  searchable: boolean;
  active: number;
  rootRef: RefObject<HTMLElement | null>;
  popRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLUListElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  setOpen: (open: boolean) => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, rootRef, popRef, setOpen]);

  useEffect(() => {
    if (open && searchable) searchRef.current?.focus({ preventScroll: true });
  }, [open, searchable, searchRef]);

  useEffect(() => {
    if (!open || active < 0) return;
    const el = listRef.current?.children[active];
    if (el instanceof HTMLElement && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [open, active, listRef]);
}
