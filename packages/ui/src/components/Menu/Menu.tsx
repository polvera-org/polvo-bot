import {
  createContext,
  forwardRef,
  useContext,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { cx } from "../../internal/cx.js";
import { Popover, type PopoverPlacement, type PopoverProps } from "../Popover/index.js";

/** Shared with `ContextMenu` (not exported from the package). */
export const MenuClose = createContext<(() => void) | null>(null);

export interface MenuProps {
  /** Render the trigger (usually an `IconButton` "More actions"); spread the props onto it. */
  trigger: PopoverProps["trigger"];
  /** `MenuItem`s and `MenuSeparator`s. */
  children: ReactNode;
  /** Default `"bottom-end"` (menus open under a right-aligned "⋯"). */
  placement?: PopoverPlacement;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  "aria-label"?: string;
  className?: string;
}

/** Action menu on a Popover (role="menu"): arrow keys, Home/End, Escape, Tab closes. */
export function Menu({
  trigger,
  children,
  placement = "bottom-end",
  className,
  ...rest
}: MenuProps) {
  return (
    <Popover
      {...rest}
      trigger={trigger}
      role="menu"
      placement={placement}
      className={cx("polvo-menu", className)}
    >
      {({ close }) => (
        <MenuClose.Provider value={close}>
          <MenuKeys close={close}>{children}</MenuKeys>
        </MenuClose.Provider>
      )}
    </Popover>
  );
}

/** Shared with `ContextMenu` (not exported from the package). */
export function MenuKeys({ close, children }: { close: () => void; children: ReactNode }) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      close();
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
    );
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (event.key === "ArrowDown") next = items[(at + 1) % items.length];
    else if (event.key === "ArrowUp") next = items[(at - 1 + items.length) % items.length];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items[items.length - 1];
    else return;
    event.preventDefault();
    next?.focus();
  };
  return (
    <div role="none" className="polvo-menu__items" onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

export interface MenuItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onSelect"> {
  /** Decorative leading icon. */
  icon?: ReactNode;
  /** Destructive action (danger text). Pair with a `ConfirmDialog`. */
  danger?: boolean;
  /** Runs after the menu closes (focus is back on the trigger, so dialogs return there). */
  onSelect?: () => void;
  /** The key that does the same, shown at the end and named in `aria-keyshortcuts`: "Alt+W". Display only. */
  shortcut?: string;
}

export const MenuItem = forwardRef<HTMLButtonElement, MenuItemProps>(function MenuItem(
  { icon, danger = false, shortcut, onSelect, onClick, className, children, ...rest },
  ref,
) {
  const close = useContext(MenuClose);
  return (
    <button
      {...rest}
      ref={ref}
      type="button"
      role="menuitem"
      aria-keyshortcuts={shortcut}
      tabIndex={-1}
      className={cx("polvo-menu__item", danger && "polvo-menu__item--danger", className)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        close?.();
        onSelect?.();
      }}
    >
      {icon != null ? (
        <span className="polvo-menu__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="polvo-menu__label">{children}</span>
      {shortcut ? (
        <span className="polvo-menu__shortcut" aria-hidden="true">
          {shortcut}
        </span>
      ) : null}
    </button>
  );
});

export type MenuSeparatorProps = HTMLAttributes<HTMLDivElement>;

export const MenuSeparator = forwardRef<HTMLDivElement, MenuSeparatorProps>(function MenuSeparator(
  { className, ...rest },
  ref,
) {
  return (
    <div {...rest} ref={ref} role="separator" className={cx("polvo-menu__separator", className)} />
  );
});
