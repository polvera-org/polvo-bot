import { Button, IconButton, Textarea } from "@polvo/ui";
import { ArrowUp, Square } from "lucide-react";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export interface ComposerProps {
  /** Called with trimmed text. May return a promise; a rejection keeps the draft. */
  onSend: (text: string) => void | Promise<void>;
  /** Run in flight: input locked, Stop shown. */
  running?: boolean;
  onStop?: () => void;
  disabled?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** Fires on every draft change (Home hides the starter prompts once you type). */
  onDraftChange?: (text: string) => void;
  /** Slot at the start of the bar, across from Send (Home puts the agent picker here). */
  composerStart?: ReactNode;
}

/** Imperative handle: starter prompts fill the box without sending. */
export interface ComposerHandle {
  fill: (text: string) => void;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  {
    onSend,
    running = false,
    onStop,
    disabled = false,
    placeholder = "Ask an agent to do something…",
    autoFocus = false,
    onDraftChange,
    composerStart,
  },
  handle,
) {
  const [text, setTextState] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const locked = running || busy || disabled;

  function setText(value: string) {
    setTextState(value);
    onDraftChange?.(value);
  }

  useImperativeHandle(handle, () => ({
    fill(value: string) {
      setText(value);
      const el = ref.current;
      if (!el) return;
      el.focus();
      requestAnimationFrame(() => el.setSelectionRange(value.length, value.length));
    },
  }));

  // Return focus to the box once a run ends / a send settles.
  useEffect(() => {
    if (!locked && autoFocus) ref.current?.focus();
  }, [locked, autoFocus]);

  async function submit() {
    const value = text.trim();
    if (value === "" || locked) return;
    setBusy(true);
    try {
      await onSend(value);
      setText("");
    } catch {
      /* caller reports the failure; keep the draft so nothing is lost */
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  const sendable = text.trim() !== "";

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Textarea
        ref={ref}
        aria-label="Message"
        placeholder={placeholder}
        autosize
        rows={1}
        value={text}
        disabled={locked}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        className="composer__input"
      />
      <div className="composer__bar">
        {composerStart ? <div className="composer__start">{composerStart}</div> : null}
        <div className="composer__actions">
          {running ? (
            <Button variant="secondary" size="sm" leadingIcon={<Square />} onClick={onStop}>
              Stop
            </Button>
          ) : (
            <IconButton
              type="submit"
              variant={sendable ? "primary" : "ghost"}
              className="composer__send"
              icon={<ArrowUp />}
              aria-label="Send"
              aria-busy={busy || undefined}
              disabled={disabled || busy || !sendable}
            />
          )}
        </div>
      </div>
    </form>
  );
});
