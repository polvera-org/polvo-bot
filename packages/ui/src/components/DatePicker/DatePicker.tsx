import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { CalendarBlankIcon, CaretLeftIcon, CaretRightIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";
import type { FieldVariant } from "../Input/index.js";
import { Popover } from "../Popover/index.js";

export interface DatePickerProps {
  /** ISO `yyyy-mm-dd`. Controlled when provided. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  label?: ReactNode;
  hint?: ReactNode;
  /** Error message. Presence marks the field invalid. */
  error?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
  /** `ghost` looks like text until hover: for panel property rows. */
  variant?: FieldVariant;
  /** Show the Today / Tomorrow / Next week shortcuts above the calendar. Default true. */
  quickPicks?: boolean;
  /** Offer "Clear" (emits `""`) when a date is set. Default true. */
  clearable?: boolean;
  /** ISO `yyyy-mm-dd` lower bound (inclusive). */
  min?: string;
  /** ISO `yyyy-mm-dd` upper bound (inclusive). */
  max?: string;
  /** Renders a hidden input so the value submits with native forms. */
  name?: string;
  id?: string;
  className?: string;
  "aria-label"?: string;
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIso(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const match = ISO_RE.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

function toIso(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addDays(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}

function addMonths(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}

function startOfWeek(date: Date): Date {
  return addDays(date, -date.getDay());
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function isSameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

/** Next Monday, strictly after `date`. */
function nextWeek(date: Date): Date {
  const offset = (8 - date.getDay()) % 7 || 7;
  return addDays(startOfDay(date), offset);
}

const dateFormatter = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
const shortFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const shortYearFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const monthFormatter = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });

/** Calendar day label for assistive tech, e.g. "Mar 15, 2026". */
function formatDate(date: Date): string {
  return dateFormatter.format(date);
}

/** Human field value: "Fri, Oct 31"; the year shows only when it isn't this year. */
function formatHuman(date: Date, today: Date = new Date()): string {
  return date.getFullYear() === today.getFullYear()
    ? shortFormatter.format(date)
    : shortYearFormatter.format(date);
}

function formatMonth(date: Date): string {
  return monthFormatter.format(date);
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

interface CalendarProps {
  value: string;
  viewMonth: Date;
  focusedDate: Date;
  min?: string;
  max?: string;
  onViewMonthChange: (month: Date) => void;
  onFocusedDateChange: (date: Date) => void;
  onSelect: (date: Date) => void;
}

function Calendar({
  value,
  viewMonth,
  focusedDate,
  min,
  max,
  onViewMonthChange,
  onFocusedDateChange,
  onSelect,
}: CalendarProps) {
  const dayRefs = useRef(new Map<string, HTMLButtonElement>());
  const selected = parseIso(value);

  useEffect(() => {
    dayRefs.current.get(toIso(focusedDate))?.focus();
  }, [focusedDate, viewMonth]);

  const isDisabled = (date: Date): boolean => {
    const iso = toIso(date);
    if (min && iso < min) return true;
    if (max && iso > max) return true;
    return false;
  };

  const moveFocus = (date: Date): void => {
    onFocusedDateChange(date);
    if (!isSameMonth(date, viewMonth)) onViewMonthChange(startOfMonth(date));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    let next: Date | null = null;
    switch (event.key) {
      case "ArrowLeft":
        next = addDays(focusedDate, -1);
        break;
      case "ArrowRight":
        next = addDays(focusedDate, 1);
        break;
      case "ArrowUp":
        next = addDays(focusedDate, -7);
        break;
      case "ArrowDown":
        next = addDays(focusedDate, 7);
        break;
      case "Home":
        next = startOfWeek(focusedDate);
        break;
      case "End":
        next = addDays(startOfWeek(focusedDate), 6);
        break;
      case "PageUp":
        next = addMonths(focusedDate, -1);
        break;
      case "PageDown":
        next = addMonths(focusedDate, 1);
        break;
      case "Enter":
      case " ": {
        event.preventDefault();
        if (!isDisabled(focusedDate)) onSelect(focusedDate);
        return;
      }
      default:
        return;
    }
    event.preventDefault();
    moveFocus(next);
  };

  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();
  const firstWeekday = startOfMonth(viewMonth).getDay();
  const dayCount = daysInMonth(year, month);
  const rowCount = Math.ceil((firstWeekday + dayCount) / 7);
  const cells: Array<Date | null> = [];
  for (let i = 0; i < rowCount * 7; i += 1) {
    const dayNumber = i - firstWeekday + 1;
    cells.push(dayNumber >= 1 && dayNumber <= dayCount ? new Date(year, month, dayNumber) : null);
  }
  const weeks: Array<Array<Date | null>> = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const todayIso = toIso(new Date());

  return (
    <div className="polvo-datepicker__calendar">
      <div className="polvo-datepicker__header">
        <button
          type="button"
          className="polvo-datepicker__nav"
          aria-label="Previous month"
          onClick={() => moveFocus(addMonths(focusedDate, -1))}
        >
          <Icon icon={CaretLeftIcon} />
        </button>
        <div className="polvo-datepicker__month" aria-live="polite">
          {formatMonth(viewMonth)}
        </div>
        <button
          type="button"
          className="polvo-datepicker__nav"
          aria-label="Next month"
          onClick={() => moveFocus(addMonths(focusedDate, 1))}
        >
          <Icon icon={CaretRightIcon} />
        </button>
      </div>
      <div className="polvo-datepicker__weekdays" aria-hidden="true">
        {WEEKDAYS.map((weekday) => (
          <span key={weekday} className="polvo-datepicker__weekday">
            {weekday}
          </span>
        ))}
      </div>
      <div
        role="grid"
        aria-label={formatMonth(viewMonth)}
        className="polvo-datepicker__grid"
        onKeyDown={onKeyDown}
      >
        {weeks.map((week, weekIndex) => (
          <div role="row" className="polvo-datepicker__row" key={weekIndex}>
            {week.map((date, dayIndex) => {
              if (!date) {
                return (
                  <div
                    role="gridcell"
                    className="polvo-datepicker__cell"
                    aria-hidden="true"
                    key={`empty-${dayIndex}`}
                  />
                );
              }
              const iso = toIso(date);
              const isSelected = selected ? toIso(selected) === iso : false;
              const isFocused = toIso(focusedDate) === iso;
              const isToday = todayIso === iso;
              return (
                <div
                  role="gridcell"
                  className="polvo-datepicker__cell"
                  aria-selected={isSelected}
                  key={iso}
                >
                  <button
                    ref={(node) => {
                      if (node) dayRefs.current.set(iso, node);
                      else dayRefs.current.delete(iso);
                    }}
                    type="button"
                    className="polvo-datepicker__day"
                    aria-label={formatDate(date)}
                    aria-current={isToday ? "date" : undefined}
                    disabled={isDisabled(date)}
                    tabIndex={isFocused ? 0 : -1}
                    onClick={() => onSelect(date)}
                  >
                    {date.getDate()}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

interface QuickPicksProps {
  value: string;
  min?: string;
  max?: string;
  clearable: boolean;
  showDates: boolean;
  onPick: (iso: string) => void;
}

function QuickPicks({ value, min, max, clearable, showDates, onPick }: QuickPicksProps) {
  const today = startOfDay(new Date());
  const picks = showDates
    ? [
        { label: "Today", date: today },
        { label: "Tomorrow", date: addDays(today, 1) },
        { label: "Next week", date: nextWeek(today) },
      ]
    : [];
  const outOfRange = (iso: string) => Boolean((min && iso < min) || (max && iso > max));
  const showClear = clearable && value !== "";
  if (picks.length === 0 && !showClear) return null;

  return (
    <div className="polvo-datepicker__quick" role="group" aria-label="Shortcuts">
      {picks.map(({ label, date }) => {
        const iso = toIso(date);
        return (
          <button
            key={label}
            type="button"
            className="polvo-datepicker__quick-pick"
            aria-pressed={iso === value}
            disabled={outOfRange(iso)}
            title={formatHuman(date)}
            onClick={() => onPick(iso)}
          >
            {label}
          </button>
        );
      })}
      {showClear ? (
        <button
          type="button"
          className="polvo-datepicker__quick-pick polvo-datepicker__quick-pick--clear"
          onClick={() => onPick("")}
        >
          Clear
        </button>
      ) : null}
    </div>
  );
}

export const DatePicker = forwardRef<HTMLButtonElement, DatePickerProps>(function DatePicker(
  {
    value,
    defaultValue,
    onChange,
    label,
    hint,
    error,
    placeholder = "Select date",
    disabled = false,
    variant = "default",
    quickPicks = true,
    clearable = true,
    min,
    max,
    name,
    id,
    className,
    "aria-label": ariaLabel,
  },
  ref,
) {
  const autoId = useId();
  const baseId = id ?? autoId;
  // The trigger's accessible name is "<label> <value>", e.g. "Due Fri, Oct 31".
  const nameId = label || ariaLabel ? `${baseId}-label` : undefined;
  const valueId = `${baseId}-value`;
  const hintId = hint ? `${baseId}-hint` : undefined;
  const errorId = error ? `${baseId}-error` : undefined;

  const isControlled = value !== undefined;
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = isControlled ? (value ?? "") : inner;
  const selected = parseIso(current);

  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState<Date>(() => startOfMonth(selected ?? new Date()));
  const [focusedDate, setFocusedDate] = useState<Date>(() => startOfDay(selected ?? new Date()));

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (!next) return;
      const base = parseIso(current) ?? new Date();
      setViewMonth(startOfMonth(base));
      setFocusedDate(startOfDay(base));
    },
    [current],
  );

  const setTriggerRef = useCallback(
    (node: HTMLButtonElement | null) => {
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  const commit = (iso: string) => {
    if (!isControlled) setInner(iso);
    onChange?.(iso);
  };

  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="polvo-field">
      {label ? (
        <span className="polvo-field__label" id={nameId}>
          {label}
        </span>
      ) : ariaLabel ? (
        <span id={nameId} hidden>
          {ariaLabel}
        </span>
      ) : null}
      <Popover
        open={open}
        onOpenChange={handleOpenChange}
        initialFocus={false}
        placement="bottom-start"
        role="dialog"
        aria-labelledby={nameId}
        className="polvo-datepicker__popover"
        trigger={({ ref: popRef, ...triggerProps }) => (
          <button
            {...triggerProps}
            ref={(node) => {
              popRef(node);
              setTriggerRef(node);
            }}
            type="button"
            disabled={disabled}
            className={cx(
              "polvo-datepicker__trigger",
              variant === "ghost" && "polvo-datepicker__trigger--ghost",
              error != null && error !== false && "polvo-datepicker__trigger--invalid",
              className,
            )}
            aria-labelledby={nameId ? `${nameId} ${valueId}` : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          >
            <span className="polvo-datepicker__icon" aria-hidden="true">
              <Icon icon={CalendarBlankIcon} />
            </span>
            <span
              id={valueId}
              className={selected ? "polvo-datepicker__value" : "polvo-datepicker__placeholder"}
            >
              {selected ? formatHuman(selected) : placeholder}
            </span>
          </button>
        )}
      >
        {({ close }) => (
          <>
            <QuickPicks
              value={current}
              min={min}
              max={max}
              clearable={clearable}
              showDates={quickPicks}
              onPick={(iso) => {
                commit(iso);
                close();
              }}
            />
            <Calendar
              value={current}
              viewMonth={viewMonth}
              focusedDate={focusedDate}
              min={min}
              max={max}
              onViewMonthChange={setViewMonth}
              onFocusedDateChange={setFocusedDate}
              onSelect={(date) => {
                commit(toIso(date));
                close();
              }}
            />
          </>
        )}
      </Popover>
      {hint ? (
        <span id={hintId} className="polvo-field__hint">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={errorId} className="polvo-field__error">
          {error}
        </span>
      ) : null}
      {name ? <input type="hidden" name={name} value={current} /> : null}
    </div>
  );
});
