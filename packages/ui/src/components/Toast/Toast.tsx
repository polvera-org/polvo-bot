import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import {
  CheckCircleIcon,
  InfoIcon,
  WarningCircleIcon,
  WarningIcon,
  XIcon,
} from "../../internal/icons.js";
import { Icon } from "../Icon/index.js";

export type ToastVariant = "info" | "success" | "warning" | "danger";

/** One inline action, e.g. "Undo" or "Try again". Clicking it runs and dismisses the toast. */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  title: ReactNode;
  description?: ReactNode;
  variant?: ToastVariant;
  action?: ToastAction;
  /** Milliseconds before auto-dismiss; `0` keeps it until dismissed. */
  duration?: number;
  /** Stable id; re-using one replaces the existing toast. */
  id?: string;
}

export interface ToastRecord {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  variant: ToastVariant;
  duration: number;
  action?: ToastAction;
}

export interface ToastContextValue {
  /** Show a toast; returns its id. */
  toast: (options: ToastOptions) => string;
  /** Remove one toast by id. */
  dismiss: (id: string) => void;
  /** Remove every toast. */
  clear: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/** Access the toast queue. Must be rendered inside a `ToastProvider`. */
export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within a <ToastProvider>");
  return ctx;
}

export interface ToastProviderProps {
  children?: ReactNode;
  /** Auto-dismiss duration in ms for toasts that do not set one. Default 5000. */
  defaultDuration?: number;
  /** Maximum visible toasts; oldest are dropped. Default 5. */
  max?: number;
  /** Portal target. Defaults to `document.body`. */
  container?: HTMLElement | null;
}

const ICONS = {
  info: InfoIcon,
  success: CheckCircleIcon,
  warning: WarningIcon,
  danger: WarningCircleIcon,
} as const;

function ToastItem({
  record,
  onDismiss,
}: {
  record: ToastRecord;
  onDismiss: (id: string) => void;
}) {
  const { id, title, description, variant, duration, action } = record;
  const glyph = ICONS[variant];
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const remaining = useRef(duration);
  const startedAt = useRef(0);

  const clearTimer = useCallback(() => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
  }, []);

  const startTimer = useCallback(() => {
    if (duration <= 0) return;
    startedAt.current = Date.now();
    timer.current = setTimeout(() => onDismiss(id), remaining.current);
  }, [duration, id, onDismiss]);

  useEffect(() => {
    startTimer();
    return clearTimer;
  }, [startTimer, clearTimer]);

  const pause = () => {
    clearTimer();
    remaining.current -= Date.now() - startedAt.current;
  };
  const resume = () => {
    if (remaining.current > 0) startTimer();
  };

  const urgent = variant === "danger" || variant === "warning";

  return (
    <div
      className={`polvo-toast polvo-toast--${variant}`}
      role={urgent ? "alert" : "status"}
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={resume}
    >
      <span className="polvo-toast__icon" aria-hidden="true">
        <Icon icon={glyph} />
      </span>
      <div className="polvo-toast__content">
        <p className="polvo-toast__title">{title}</p>
        {description ? <p className="polvo-toast__description">{description}</p> : null}
      </div>
      {action ? (
        <button
          type="button"
          className="polvo-toast__action"
          onClick={() => {
            action.onClick();
            onDismiss(id);
          }}
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="polvo-toast__dismiss"
        aria-label="Dismiss"
        onClick={() => onDismiss(id)}
      >
        <Icon icon={XIcon} />
      </button>
    </div>
  );
}

export function ToastProvider({
  children,
  defaultDuration = 5000,
  max = 5,
  container,
}: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const seq = useRef(0);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clear = useCallback(() => setToasts([]), []);

  const toast = useCallback(
    (options: ToastOptions) => {
      const id = options.id ?? `polvo-toast-${++seq.current}`;
      const record: ToastRecord = {
        id,
        title: options.title,
        description: options.description,
        variant: options.variant ?? "info",
        duration: options.duration ?? defaultDuration,
        ...(options.action ? { action: options.action } : {}),
      };
      setToasts((prev) => {
        const exists = prev.some((t) => t.id === id);
        const next = exists ? prev.map((t) => (t.id === id ? record : t)) : [...prev, record];
        return next.slice(-max);
      });
      return id;
    },
    [defaultDuration, max],
  );

  const value = useMemo<ToastContextValue>(
    () => ({ toast, dismiss, clear }),
    [toast, dismiss, clear],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {typeof document !== "undefined"
        ? createPortal(
            <div
              className="polvo-toast__region polvo-scroll"
              role="status"
              aria-live="polite"
              aria-label="Notifications"
            >
              {toasts.map((record) => (
                <ToastItem key={record.id} record={record} onDismiss={dismiss} />
              ))}
            </div>,
            container ?? document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}
