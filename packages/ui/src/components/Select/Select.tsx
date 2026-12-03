import {
  useCallback,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";

import { cx } from "../../internal/cx.js";
import { CaretDownIcon } from "../../internal/icons.js";
import { useAnchoredPosition } from "../../internal/position.js";
import { Icon } from "../Icon/index.js";
import type { FieldVariant } from "../Input/index.js";
import { edge, filtered, type SelectOption } from "./options.js";
import { SelectPopup, usePopupEffects } from "./SelectPopup.js";
import { useSelectKeys } from "./useSelectKeys.js";

export type { SelectOption } from "./options.js";

export interface SelectProps {
  options: readonly SelectOption[];
  /** Controlled value. Omit for uncontrolled. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  /** `ghost` looks like text until hover: for panel property rows. */
  variant?: FieldVariant;
  /** Renders a hidden input so the value submits with native forms. */
  name?: string;
  id?: string;
  className?: string;
  "aria-label"?: string;
  /** A search field at the top of the list that narrows it as you type: for long lists. */
  searchable?: boolean;
  /** The search field's accessible name. */
  searchLabel?: string;
  searchPlaceholder?: string;
  /** Shown when the search matches nothing. */
  noMatches?: ReactNode;
}

/**
 * What the trigger shows: the selected option (with its icon), or the placeholder, in one cell
 * that can shrink to nothing (Select.css), then the chevron.
 */
function TriggerValue({ selected, placeholder }: { selected: SelectOption | undefined; placeholder: string }) {
  return (
    <>
      <span className="polvo-select__current">
        {selected?.icon != null && (
          <span className="polvo-select__icon" aria-hidden="true">
            {selected.icon}
          </span>
        )}
        <span className={selected ? "polvo-select__value" : "polvo-select__placeholder"}>
          {selected ? selected.label : placeholder}
        </span>
      </span>
      <span className="polvo-select__chevron" aria-hidden="true">
        <Icon icon={CaretDownIcon} />
      </span>
    </>
  );
}

/** The combobox button that opens the list; the field's label and notes describe it. */
function Trigger({
  ref,
  id,
  listId,
  open,
  activeId,
  labelId,
  ariaLabel,
  describedBy,
  error,
  ghost,
  disabled,
  onClick,
  onKeyDown,
  children,
}: {
  ref: Ref<HTMLButtonElement>;
  id: string;
  listId: string;
  open: boolean;
  /** The highlighted option of a plain list (a searchable one points from its search field). */
  activeId: string | undefined;
  labelId: string | undefined;
  ariaLabel: string | undefined;
  /** The ids of the hint and the error, space-separated; empty when neither is there. */
  describedBy: string;
  error: ReactNode;
  ghost: boolean;
  disabled: boolean | undefined;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <button
      ref={ref}
      id={id}
      type="button"
      role="combobox"
      className={cx(
        "polvo-select__trigger",
        ghost && "polvo-select__trigger--ghost",
        error != null && error !== false && "polvo-select__trigger--invalid",
      )}
      disabled={disabled}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={listId}
      aria-activedescendant={activeId}
      aria-labelledby={labelId ? `${labelId} ${id}` : undefined}
      aria-label={labelId ? undefined : ariaLabel}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy || undefined}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {children}
    </button>
  );
}

/** The hint and the error under the field, each with the id the trigger points to. */
function FieldNotes({ baseId, hint, error }: { baseId: string; hint: ReactNode; error: ReactNode }) {
  return (
    <>
      {hint && (
        <span id={`${baseId}-hint`} className="polvo-field__hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={`${baseId}-error`} className="polvo-field__error">
          {error}
        </span>
      )}
    </>
  );
}

/**
 * The kit's dropdown: a combobox trigger and a portaled listbox, never the browser's `<select>`.
 * The keyboard is `useSelectKeys`; what opens (the list, and the search over a searchable one) is
 * `SelectPopup`.
 */
export function Select({
  options,
  value,
  defaultValue,
  onChange,
  placeholder = "Select…",
  label,
  hint,
  error,
  disabled,
  variant,
  name,
  id,
  className,
  "aria-label": ariaLabel,
  searchable,
  searchLabel,
  searchPlaceholder,
  noMatches,
}: SelectProps) {
  const autoId = useId();
  const baseId = id ?? autoId;
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-opt-${i}`;
  const off = disabled === true;
  const search = searchable === true;

  const isControlled = value !== undefined;
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = isControlled ? value : inner;
  const selectedIndex = options.findIndex((o) => o.value === current);

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState("");
  // What the list shows: every option, or what the search keeps. `active` indexes this.
  const shown = search ? filtered(options, query) : options;

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** The floating element: the list itself, or the box holding the search and the list. */
  const popRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { style: listStyle, placement } = useAnchoredPosition(open, triggerRef, popRef, {
    placement: "bottom-start",
    matchWidth: true,
  });

  const openList = useCallback(
    (initial = "") => {
      if (off) return;
      const list = search ? filtered(options, initial) : options;
      const at = list.findIndex((o) => o.value === current);
      setQuery(initial);
      setActive(at >= 0 && !list[at]?.disabled ? at : edge(list, 1));
      setOpen(true);
    },
    [off, options, current, search],
  );

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  const commit = (i: number) => {
    const opt = shown[i];
    if (!opt || opt.disabled) return;
    if (!isControlled) setInner(opt.value);
    onChange?.(opt.value);
    close(true);
  };

  const keys = useSelectKeys({
    disabled: off,
    searchable: search,
    open,
    options,
    shown,
    active,
    setActive,
    selectedIndex,
    openList,
    commit,
    close,
  });

  usePopupEffects({ open, searchable: search, active, rootRef, popRef, listRef, searchRef, setOpen });

  const labelId = label ? `${baseId}-label` : undefined;
  const describedBy = [hint ? `${baseId}-hint` : "", error ? `${baseId}-error` : ""]
    .filter(Boolean)
    .join(" ");

  const popup = (
    <SelectPopup
      searchable={search}
      listId={listId}
      optionId={optionId}
      labelledBy={labelId}
      ariaLabel={ariaLabel}
      shown={shown}
      active={active}
      selected={shown.findIndex((o) => o.value === current)}
      placement={placement}
      style={listStyle}
      popRef={popRef}
      listRef={listRef}
      searchRef={searchRef}
      query={query}
      searchLabel={searchLabel}
      searchPlaceholder={searchPlaceholder}
      noMatches={noMatches}
      onActive={setActive}
      onPick={commit}
      onSearch={(text) => {
        setQuery(text);
        setActive(edge(filtered(options, text), 1));
      }}
      onSearchKey={keys.onSearchKey}
    />
  );

  return (
    <div className="polvo-field">
      {label && (
        <span className="polvo-field__label" id={labelId}>
          {label}
        </span>
      )}
      <div ref={rootRef} className={cx("polvo-select", className)}>
        <Trigger
          ref={triggerRef}
          id={baseId}
          listId={listId}
          open={open}
          activeId={open && !search && active >= 0 ? optionId(active) : undefined}
          labelId={labelId}
          ariaLabel={ariaLabel}
          describedBy={describedBy}
          error={error}
          ghost={variant === "ghost"}
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : openList())}
          onKeyDown={keys.onTriggerKey}
        >
          <TriggerValue selected={options[selectedIndex]} placeholder={placeholder} />
        </Trigger>
        {open && typeof document !== "undefined" ? createPortal(popup, document.body) : null}
        {name && <input type="hidden" name={name} value={current} />}
      </div>
      <FieldNotes baseId={baseId} hint={hint} error={error} />
    </div>
  );
}
