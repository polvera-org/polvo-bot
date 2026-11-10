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
import { CaretDownIcon, CheckIcon } from "../../internal/icons.js";
import { useAnchoredPosition } from "../../internal/position.js";
import { Icon } from "../Icon/index.js";
import type { FieldVariant } from "../Input/index.js";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Decorative visual before the label, in the list and the trigger (e.g. an avatar). */
  icon?: ReactNode;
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
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const { style: listStyle, placement } = useAnchoredPosition(open, triggerRef, listRef, {
    placement: "bottom-start",
    matchWidth: true,
  });
  const typed = useRef({ text: "", at: 0 });

  const openList = useCallback(() => {
    if (disabled) return;
    setActive(selectedIndex >= 0 ? selectedIndex : edge(options, 1));
    setOpen(true);
  }, [disabled, options, selectedIndex]);

  const commit = (i: number) => {
    const opt = options[i];
    if (!opt || opt.disabled) return;
    if (!isControlled) setInner(opt.value);
    onChange?.(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  // click-outside closes (the list is portaled, so check it separately)
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  // keep highlighted option in view
  useEffect(() => {
    if (!open || active < 0) return;
    const el = listRef.current?.children[active];
    if (el instanceof HTMLElement && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [open, active]);

  const typeahead = (char: string) => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > TYPEAHEAD_RESET_MS ? char : t.text + char;
    t.at = now;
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

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        if (!open) return openList();
        setActive((a) => step(options, a, e.key === "ArrowDown" ? 1 : -1));
        return;
      }
      case "Home":
      case "End": {
        e.preventDefault();
        if (!open) return openList();
        setActive(edge(options, e.key === "Home" ? 1 : -1));
        return;
      }
      case "Enter":
      case " ": {
        e.preventDefault();
        if (open) commit(active);
        else openList();
        return;
      }
      case "Escape": {
        if (open) {
          e.preventDefault();
          setOpen(false);
        }
        return;
      }
      case "Tab": {
        setOpen(false);
        return;
      }
      default: {
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typeahead(e.key);
      }
    }
  };

  const hintId = hint ? `${baseId}-hint` : undefined;
  const errorId = error ? `${baseId}-error` : undefined;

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
          aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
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
        {open && typeof document !== "undefined"
          ? createPortal(
              <ul
                ref={listRef}
                id={listId}
                role="listbox"
                tabIndex={-1}
                aria-labelledby={label ? `${baseId}-label` : undefined}
                aria-label={label ? undefined : ariaLabel}
                className="polvo-select__list polvo-scroll"
                data-placement={placement}
                style={listStyle}
                // keep focus on the trigger while interacting with the list
                onMouseDown={(e) => e.preventDefault()}
              >
                {options.map((o, i) => (
                  <li
                    key={o.value}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === selectedIndex}
                    aria-disabled={o.disabled || undefined}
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
                    <span className="polvo-select__option-label">{o.label}</span>
                    {i === selectedIndex ? (
                      <span className="polvo-select__check" aria-hidden="true">
                        <Icon icon={CheckIcon} />
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>,
              document.body,
            )
          : null}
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
