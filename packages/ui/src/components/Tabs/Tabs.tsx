import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type KeyboardEvent,
} from "react";

export type TabsOrientation = "horizontal" | "vertical";

export interface TabsProps extends HTMLAttributes<HTMLDivElement> {
  /** Controlled active value. Omit for uncontrolled. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  orientation?: TabsOrientation;
}

export type TabListProps = HTMLAttributes<HTMLDivElement>;

export interface TabProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Identifies this tab and its matching `TabPanel`. Must be unique within the `Tabs`. */
  value: string;
}

export interface TabPanelProps extends HTMLAttributes<HTMLDivElement> {
  /** Must match the `value` of its `Tab`. */
  value: string;
}

interface TabsContextValue {
  value: string;
  setValue: (value: string) => void;
  baseId: string;
  orientation: TabsOrientation;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabs(): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error("Tabs parts (TabList/Tab/TabPanel) must be rendered inside <Tabs>.");
  return ctx;
}

function safeId(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}

export const Tabs = forwardRef<HTMLDivElement, TabsProps>(function Tabs(
  { value, defaultValue, onValueChange, orientation = "horizontal", className, children, ...rest },
  ref,
) {
  const baseId = useId();
  const isControlled = value !== undefined;
  const [inner, setInner] = useState(defaultValue ?? "");
  const current = isControlled ? value : inner;

  const setValue = (next: string) => {
    if (!isControlled) setInner(next);
    onValueChange?.(next);
  };

  return (
    <TabsContext.Provider value={{ value: current, setValue, baseId, orientation }}>
      <div
        {...rest}
        ref={ref}
        className={["polvo-tabs", orientation === "vertical" && "polvo-tabs--vertical", className]
          .filter(Boolean)
          .join(" ")}
        data-orientation={orientation}
      >
        {children}
      </div>
    </TabsContext.Provider>
  );
});

export const TabList = forwardRef<HTMLDivElement, TabListProps>(function TabList(
  { className, onKeyDown, ...rest },
  ref,
) {
  const { value, setValue, orientation } = useTabs();

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    const isNext =
      (orientation === "horizontal" && e.key === "ArrowRight") ||
      (orientation === "vertical" && e.key === "ArrowDown");
    const isPrev =
      (orientation === "horizontal" && e.key === "ArrowLeft") ||
      (orientation === "vertical" && e.key === "ArrowUp");
    const isEdge = e.key === "Home" || e.key === "End";

    if (!isNext && !isPrev && !isEdge) return;
    e.preventDefault();

    const tabs = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])'),
    );
    if (tabs.length === 0) return;

    const activeIndex = tabs.findIndex((tab) => tab === document.activeElement);
    const currentIndex =
      activeIndex >= 0 ? activeIndex : tabs.findIndex((tab) => tab.dataset.value === value);

    let nextIndex: number;
    if (isNext || isPrev) {
      const from = currentIndex >= 0 ? currentIndex : isNext ? -1 : tabs.length;
      nextIndex = (from + (isNext ? 1 : -1) + tabs.length) % tabs.length;
    } else {
      nextIndex = e.key === "Home" ? 0 : tabs.length - 1;
    }

    const next = tabs[nextIndex];
    if (!next) return;
    next.focus();
    if (next.dataset.value !== undefined) setValue(next.dataset.value);
  };

  return (
    <div
      {...rest}
      ref={ref}
      role="tablist"
      aria-orientation={orientation}
      className={["polvo-tabs__list", className].filter(Boolean).join(" ")}
      onKeyDown={onListKeyDown}
    />
  );
});

export const Tab = forwardRef<HTMLButtonElement, TabProps>(function Tab(
  { value: tabValue, disabled = false, className, onClick, children, ...rest },
  ref,
) {
  const { value, setValue, baseId } = useTabs();
  const selected = value === tabValue;
  const tabId = `${baseId}-tab-${safeId(tabValue)}`;
  const panelId = `${baseId}-panel-${safeId(tabValue)}`;

  return (
    <button
      {...rest}
      ref={ref}
      id={tabId}
      type="button"
      role="tab"
      data-value={tabValue}
      disabled={disabled}
      aria-selected={selected}
      aria-controls={panelId}
      tabIndex={selected ? 0 : -1}
      className={["polvo-tabs__tab", className].filter(Boolean).join(" ")}
      onClick={(e) => {
        setValue(tabValue);
        onClick?.(e);
      }}
    >
      {children}
    </button>
  );
});

export const TabPanel = forwardRef<HTMLDivElement, TabPanelProps>(function TabPanel(
  { value: panelValue, className, children, ...rest },
  ref,
) {
  const { value, baseId } = useTabs();
  const selected = value === panelValue;
  const tabId = `${baseId}-tab-${safeId(panelValue)}`;
  const panelId = `${baseId}-panel-${safeId(panelValue)}`;

  return (
    <div
      {...rest}
      ref={ref}
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      tabIndex={0}
      hidden={!selected}
      className={["polvo-tabs__panel", className].filter(Boolean).join(" ")}
    >
      {children}
    </div>
  );
});
