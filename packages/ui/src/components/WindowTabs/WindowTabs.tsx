import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ForwardedRef,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { XIcon } from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export interface WindowTabsProps extends Omit<HTMLAttributes<HTMLDivElement>, "role"> {
  /** What the tabs are: "Open chats". */
  "aria-label": string;
  /** `WindowTab`s, in strip order. */
  children?: ReactNode;
}

export interface WindowTabProps extends Omit<
  HTMLAttributes<HTMLButtonElement>,
  "children" | "onSelect" | "role"
> {
  /** This tab's content is the one on screen. At most one per strip; none is fine. */
  selected?: boolean;
  /** The strip's one keyboard stop when no tab is selected (usually the first). */
  tabStop?: boolean;
  /** 20px slot before the label: an `AgentAvatar` or a small icon tile. */
  media?: ReactNode;
  /** Who or what the tab is. Truncates last. */
  label: ReactNode;
  /** Dim, after " · ": the chat's title. Truncates first. */
  detail?: ReactNode;
  /** A small state mark at the end (dots, a badge). Hover and keyboard focus swap it for the cross. */
  mark?: ReactNode;
  /** The pane count of a group, in a small chip after the label ("3"). Omit, or 0, for none. */
  count?: number;
  /** Swap the label for a text input holding the name. Enter or blur commits, Escape cancels. */
  editing?: boolean;
  /**
   * The edit ended. A string is the new name, trimmed; `""` means the name was cleared (the app
   * goes back to its automatic name); `null` means cancelled (Escape): keep the old one. Called
   * once per edit; the app then sets `editing` false, and focus returns to the tab after Enter or
   * Escape (not after a blur, which has already put it elsewhere).
   */
  onRename?: (name: string | null) => void;
  /** Start value of the input. Default: `label` when it is text. */
  renameValue?: string;
  /** The input's accessible name. Default "Name". */
  renameLabel?: string;
  /** Longest name. Default 40. */
  renameMaxLength?: number;
  /** The whole tab in words, for screen readers: "Zine Editor, Cover ideas, needs your OK". */
  accessibleName: string;
  /** Id of the element the tabs drive (`aria-controls`). */
  controls?: string;
  /** Click, Enter or Space. Arrow keys only move focus. */
  onSelect: () => void;
  /** Cross, middle-click or Delete. Omit for a tab that cannot be closed. */
  onClose?: () => void;
  /** The cross's accessible name. Default: `Close the tab "<accessibleName>"`. */
  closeLabel?: string;
  /** The cross's tooltip. Default "Close tab". */
  closeTitle?: string;
}

function setRef<T>(ref: ForwardedRef<T>, node: T | null): void {
  if (typeof ref === "function") ref(node);
  else if (ref) ref.current = node;
}

const tabsOf = (from: Element | null): HTMLElement[] =>
  Array.from(
    from?.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [],
  );

function TabBody({
  media,
  label,
  detail,
  count,
  mark,
  editing,
}: Pick<WindowTabProps, "media" | "label" | "detail" | "count" | "mark" | "editing">) {
  return (
    <>
      {media != null ? (
        <span className="polvo-window-tab__media" aria-hidden="true">
          {media}
        </span>
      ) : null}
      {editing ? null : (
        <>
          <span className="polvo-window-tab__text" aria-hidden="true">
            <span className="polvo-window-tab__label">{label}</span>
            {detail != null && detail !== "" ? (
              <span className="polvo-window-tab__detail">{detail}</span>
            ) : null}
          </span>
          <PaneCount count={count} />
          {mark != null ? (
            <span className="polvo-window-tab__mark" aria-hidden="true">
              {mark}
            </span>
          ) : null}
        </>
      )}
    </>
  );
}

function PaneCount({ count }: { count: number | undefined }) {
  if (count == null || count <= 0) return null;
  return (
    <span
      className="polvo-window-tab__count"
      title={count === 1 ? "1 pane" : `${count} panes`}
      aria-hidden="true"
    >
      {count}
    </span>
  );
}

function RenameInput({
  initial,
  label,
  maxLength,
  onDone,
}: {
  initial: string;
  label: string;
  maxLength: number;
  onDone: (name: string | null, how: "enter" | "escape" | "blur") => void;
}) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement | null>(null);
  const done = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const finish = (name: string | null, how: "enter" | "escape" | "blur") => {
    if (done.current) return;
    done.current = true;
    // The guard only stops the blur that follows the input's removal. If the app ignores the
    // result and keeps editing, the next Enter or Escape must still count.
    queueMicrotask(() => {
      done.current = false;
    });
    onDone(name, how);
  };

  return (
    <input
      ref={input}
      type="text"
      className="polvo-window-tab__rename"
      value={value}
      maxLength={maxLength}
      aria-label={label}
      autoComplete="off"
      spellCheck={false}
      onChange={(e: ChangeEvent<HTMLInputElement>) => setValue(e.target.value)}
      onBlur={() => finish(value.trim(), "blur")}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // typing is not the strip's: arrows, Home, End, Space and Delete stay in the field
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(value.trim(), "enter");
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null, "escape");
        }
      }}
    />
  );
}

/**
 * A browser-style tab strip for things that stay open across screens (the open chats). Unlike
 * `Tabs`, it has no panels: each tab is a navigation the app does in `onSelect`. Roving focus
 * with Arrow Left/Right (wrapping), Home and End; activation is manual (Enter or Space).
 */
export const WindowTabs = forwardRef<HTMLDivElement, WindowTabsProps>(function WindowTabs(
  { className, onKeyDown, children, ...rest },
  ref,
) {
  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    const next = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (next === 0 && e.key !== "Home" && e.key !== "End") return;
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    const at = tabs.indexOf(document.activeElement as HTMLElement);
    if (at < 0 || tabs.length === 0) return;
    e.preventDefault();
    const to =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? tabs.length - 1
          : (at + next + tabs.length) % tabs.length;
    tabs[to]?.focus();
  };
  return (
    <div
      {...rest}
      ref={ref}
      role="tablist"
      aria-orientation="horizontal"
      className={cx("polvo-window-tabs", className)}
      onKeyDown={onListKeyDown}
    >
      {children}
    </div>
  );
});

/** One tab of a `WindowTabs` strip: media, label, dim detail, a state mark and a close cross. */
export const WindowTab = forwardRef<HTMLButtonElement, WindowTabProps>(function WindowTab(
  {
    selected = false,
    tabStop = false,
    media,
    label,
    detail,
    mark,
    count,
    editing = false,
    onRename,
    renameValue,
    renameLabel = "Name",
    renameMaxLength = 40,
    accessibleName,
    controls,
    onSelect,
    onClose,
    closeLabel,
    closeTitle = "Close tab",
    className,
    onKeyDown,
    ...rest
  },
  ref,
) {
  const tab = useRef<HTMLButtonElement | null>(null);
  const refocus = useRef(false);

  // After Enter or Escape the input is gone and focus would fall to the page: put it on the tab.
  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    tab.current?.focus();
  }, [editing]);

  // The selected tab is always in view, however far the strip is scrolled.
  useEffect(() => {
    if (selected) tab.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected]);

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || e.key !== "Delete" || !onClose) return;
    e.preventDefault();
    // Focus goes where the eye goes: the tab that slides under this one, else the one before.
    const tabs = tabsOf(e.currentTarget);
    const at = tabs.indexOf(e.currentTarget);
    (tabs[at + 1] ?? tabs[at - 1])?.focus();
    onClose();
  };
  // A middle-click closes, as in a browser. Pressing it must not start the browser's autoscroll.
  const onMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button === 1 && onClose) e.preventDefault();
  };
  const onAuxClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 1 || !onClose) return;
    e.preventDefault();
    onClose();
  };

  return (
    <div
      role="presentation"
      className={cx("polvo-window-tab", className)}
      data-selected={selected || undefined}
      data-closable={onClose ? true : undefined}
      data-editing={editing || undefined}
      onMouseDown={onMouseDown}
      onAuxClick={onAuxClick}
    >
      <button
        {...rest}
        ref={(node) => {
          tab.current = node;
          setRef(ref, node);
        }}
        type="button"
        role="tab"
        className="polvo-window-tab__tab"
        aria-selected={selected}
        aria-controls={controls}
        aria-label={accessibleName}
        tabIndex={selected || tabStop ? 0 : -1}
        onClick={onSelect}
        onKeyDown={onTabKeyDown}
      >
        <TabBody
          media={media}
          label={label}
          detail={detail}
          count={count}
          mark={mark}
          editing={editing}
        />
      </button>
      {editing ? (
        <RenameInput
          initial={renameValue ?? (typeof label === "string" ? label : "")}
          label={renameLabel}
          maxLength={renameMaxLength}
          onDone={(name, how) => {
            refocus.current = how !== "blur";
            onRename?.(name);
          }}
        />
      ) : null}
      {onClose ? (
        <button
          type="button"
          tabIndex={-1}
          className="polvo-window-tab__close"
          aria-label={closeLabel ?? `Close the tab "${accessibleName}"`}
          title={closeTitle}
          onClick={onClose}
        >
          <Icon icon={XIcon} size={14} />
        </button>
      ) : null}
    </div>
  );
});
