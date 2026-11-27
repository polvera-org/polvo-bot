import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { cx } from "../../internal/cx.js";
import { CaretDownIcon, CheckIcon, MagnifyingGlassIcon } from "../../internal/icons.js";
import { useAnchoredPosition } from "../../internal/position.js";
import { Icon } from "../Icon/index.js";
import { Input, type FieldVariant } from "../Input/index.js";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Decorative visual before the label, in the list and the trigger (e.g. an avatar). */
  icon?: ReactNode;
  /** Secondary text under the label, in the list only. A search matches it too. */
  description?: string;
}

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

const TYPEAHEAD_RESET_MS = 600;

/** Step to the next enabled option from `from` in `dir`, clamped (no wrap). */
function step(options: readonly SelectOption[], from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < options.length; i += dir) {
    if (!options[i]?.disabled) return i;
  }
  return from;
}

function edge(options: readonly SelectOption[], dir: 1 | -1): number {
  const idxs = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
  return (dir === 1 ? idxs.at(0) : idxs.at(-1)) ?? -1;
}

/** The options a search keeps: the label or the description contains it, any case. */
function filtered(options: readonly SelectOption[], query: string): readonly SelectOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  return options.filter(
    (o) => o.label.toLowerCase().includes(q) || (o.description ?? "").toLowerCase().includes(q),
  );
}

export function Select({
  options,
  value,
  defaultValue,
  onChange,
  placeholder = "Select…",
  label,
  hint,
  error,
  disabled = false,
  variant = "default",
  name,
  id,
  className,
  "aria-label": ariaLabel,
  searchable = false,
  searchLabel = "Search",
  searchPlaceholder = "Search…",
  noMatches = "Nothing matches.",
}: SelectProps) {
  const autoId = useId();
  const baseId = id ?? autoId;
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-opt-${i}`;

  const isControlled = value !== undefined;
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = isControlled ? value : inner;
  const selectedIndex = options.findIndex((o) => o.value === current);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState("");
  // What the list shows: every option, or what the search keeps. `active` indexes this.
  const shown = searchable ? filtered(options, query) : options;
  const shownSelected = shown.findIndex((o) => o.value === current);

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
  const typed = useRef({ text: "", at: 0 });

  const openList = useCallback(
    (initial = "") => {
      if (disabled) return;
      const list = searchable ? filtered(options, initial) : options;
      const at = list.findIndex((o) => o.value === current);
      setQuery(initial);
      setActive(at >= 0 && !list[at]?.disabled ? at : edge(list, 1));
      setOpen(true);
    },
    [disabled, options, current, searchable],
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

  const search = (text: string) => {
    setQuery(text);
    setActive(edge(filtered(options, text), 1));
  };

  // click-outside closes (the list is portaled, so check it separately)
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // a searchable list takes the focus into its search field
  useEffect(() => {
    if (open && searchable) searchRef.current?.focus({ preventScroll: true });
  }, [open, searchable]);

  // keep highlighted option in view
  useEffect(() => {
    if (!open || active < 0) return;
    const el = listRef.current?.children[active];
    if (el instanceof HTMLElement && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [open, active]);

  /** `at`: the key event's time stamp, so the reset needs no clock read. */
  const typeahead = (char: string, at: number) => {
    const t = typed.current;
    t.text = at - t.at > TYPEAHEAD_RESET_MS ? char : t.text + char;
    t.at = at;
    const q = t.text.toLowerCase();
    // repeated single letter cycles through matches
    const start = t.text.length === 1 ? (open ? active : selectedIndex) + 1 : Math.max(active, 0);
    const ordered = [...options.keys()].map((_, k) => (start + k) % options.length);
    const hit = ordered.find((i) => {
      const o = options[i];
      return o && !o.disabled && o.label.toLowerCase().startsWith(q);
    });
    if (hit === undefined) return;
    if (open) setActive(hit);
    else commit(hit);
  };

  /** The keys the open list answers, from the trigger or the search field. True when handled. */
  const listKey = (e: KeyboardEvent<HTMLElement>, fromSearch: boolean): boolean => {
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        e.preventDefault();
        setActive((a) => step(shown, a, e.key === "ArrowDown" ? 1 : -1));
        return true;
      case "Home":
      case "End":
        // in the search field they move the caret
        if (fromSearch) return false;
        e.preventDefault();
        setActive(edge(shown, e.key === "Home" ? 1 : -1));
        return true;
      case "Enter":
        e.preventDefault();
        commit(active);
        return true;
      case "Escape":
        e.preventDefault();
        close(fromSearch);
        return true;
      case "Tab":
        // from the search field, focus goes back to the trigger first, so Tab moves on from there
        close(fromSearch);
        return true;
      default:
        return false;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        e.preventDefault();
        openList();
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openList();
      } else if (printable) {
        if (searchable) {
          e.preventDefault();
          openList(e.key);
        } else typeahead(e.key, e.timeStamp);
      }
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      commit(active);
      return;
    }
    if (listKey(e, false)) return;
    if (printable && !searchable) typeahead(e.key, e.timeStamp);
  };

  const hintId = hint ? `${baseId}-hint` : undefined;
  const errorId = error ? `${baseId}-error` : undefined;

  const listbox = (
    <ul
      ref={(el) => {
        listRef.current = el;
        if (!searchable) popRef.current = el;
      }}
      id={listId}
      role="listbox"
      tabIndex={-1}
      aria-labelledby={label ? `${baseId}-label` : undefined}
      aria-label={label ? undefined : ariaLabel}
      className={cx(
        searchable ? "polvo-select__options" : "polvo-select__list",
        "polvo-scroll",
      )}
      data-placement={searchable ? undefined : placement}
      style={searchable ? undefined : listStyle}
      // keep focus on the trigger (or the search field) while interacting with the list
      onMouseDown={(e) => e.preventDefault()}
    >
      {shown.map((o, i) => {
        const described = o.description ? `${optionId(i)}-description` : undefined;
        return (
          <li
            key={o.value}
            id={optionId(i)}
            role="option"
            aria-selected={i === shownSelected}
            aria-disabled={o.disabled || undefined}
            aria-labelledby={described ? `${optionId(i)}-label` : undefined}
            aria-describedby={described}
            data-active={i === active || undefined}
            className="polvo-select__option"
            onMouseEnter={() => !o.disabled && setActive(i)}
            onClick={() => commit(i)}
          >
            {o.icon != null && (
              <span className="polvo-select__icon" aria-hidden="true">
                {o.icon}
              </span>
            )}
            {described ? (
              <span className="polvo-select__option-text">
                <span id={`${optionId(i)}-label`} className="polvo-select__option-label">
                  {o.label}
                </span>
                <span id={described} className="polvo-select__option-description">
                  {o.description}
                </span>
              </span>
            ) : (
              <span className="polvo-select__option-label">{o.label}</span>
            )}
            {i === shownSelected ? (
              <span className="polvo-select__check" aria-hidden="true">
                <Icon icon={CheckIcon} />
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );

  const popup = searchable ? (
    <div
      ref={(el) => {
        popRef.current = el;
      }}
      className="polvo-select__list polvo-select__list--search"
      data-placement={placement}
      style={listStyle}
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
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            listKey(e, true);
          }}
        />
      </div>
      {listbox}
      {shown.length === 0 ? (
        <p className="polvo-select__empty" role="status">
          {noMatches}
        </p>
      ) : null}
    </div>
  ) : (
    listbox
  );

  return (
    <div className="polvo-field">
      {label && (
        <span className="polvo-field__label" id={`${baseId}-label`}>
          {label}
        </span>
      )}
      <div ref={rootRef} className={cx("polvo-select", className)}>
        <button
          ref={triggerRef}
          id={baseId}
          type="button"
          role="combobox"
          className={cx(
            "polvo-select__trigger",
            variant === "ghost" && "polvo-select__trigger--ghost",
            error != null && error !== false && "polvo-select__trigger--invalid",
          )}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={
            open && !searchable && active >= 0 ? optionId(active) : undefined
          }
          aria-labelledby={label ? `${baseId}-label ${baseId}` : undefined}
          aria-label={label ? undefined : ariaLabel}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId, errorId].filter(Boolean).join(" ") || undefined}
          onClick={() => (open ? setOpen(false) : openList())}
          onKeyDown={onKeyDown}
        >
          {selected?.icon != null && (
            <span className="polvo-select__icon" aria-hidden="true">
              {selected.icon}
            </span>
          )}
          <span className={selected ? "polvo-select__value" : "polvo-select__placeholder"}>
            {selected ? selected.label : placeholder}
          </span>
          <span className="polvo-select__chevron" aria-hidden="true">
            <Icon icon={CaretDownIcon} />
          </span>
        </button>
        {open && typeof document !== "undefined" ? createPortal(popup, document.body) : null}
        {name && <input type="hidden" name={name} value={current} />}
      </div>
      {hint && (
        <span id={hintId} className="polvo-field__hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId} className="polvo-field__error">
          {error}
        </span>
      )}
    </div>
  );
}
