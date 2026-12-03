import { SkeletonList, Textarea } from "@polvo/ui";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import type { SurfaceControl } from "./MarkdownEditorSurface";

import "./markdown-editor.css";

/**
 * Tiptap and ProseMirror are most of the editor's weight and most screens never show one, so the
 * editing surface arrives in its own chunk, the first time a markdown field is on screen.
 */
const MarkdownEditorSurface = lazy(() =>
  import("./MarkdownEditorSurface").then((m) => ({ default: m.MarkdownEditorSurface })),
);

/** Why a value is in a plain text field (see `holdsAsWritten` in lib/markdownEditor.ts). */
const PLAIN_NOTE = "Shown as plain text so nothing in it changes.";

/** How far the editor's reports may run ahead of the form's renders. */
const MAX_ECHOES = 64;

/** What a form can do with the field, like a textarea's ref. */
export interface MarkdownEditorHandle {
  focus(options?: FocusOptions): void;
}

export interface MarkdownEditorProps {
  label: ReactNode;
  /** The markdown. */
  value: string;
  /** The markdown after an edit by the owner; never called for a new `value` from outside. */
  onChange: (markdown: string) => void;
  /**
   * True from the first key of an edit `onChange` has not had yet, false once it has (or a new
   * `value` replaced it). Only a long document waits for typing to pause before `onChange`; a
   * form ORs this into its unsaved state, so leaving in that pause still asks first.
   */
  onPending?: (pending: boolean) => void;
  placeholder?: string;
  hint?: ReactNode;
  /** Presence marks the field invalid. */
  error?: ReactNode;
  id?: string;
  className?: string;
  ref?: Ref<MarkdownEditorHandle>;
}

/**
 * A markdown field you edit formatted: headings, lists, bold, code and links show as they read,
 * and the value stays a markdown string. Use it for long markdown a person writes (agent
 * instructions). Keyboard: the usual markdown shortcuts and Mod-B / Mod-I; Escape leaves the
 * field, so Tab goes on to the next control (in a list, Tab indents).
 *
 * A value the editor would rewrite (a `__dunder__` name, a definition no link uses) is shown in a
 * plain text field instead, with a note, and kept byte for byte.
 */
export function MarkdownEditor({
  label,
  value,
  onChange,
  onPending,
  placeholder,
  hint,
  error,
  id,
  className,
  ref,
}: MarkdownEditorProps) {
  const autoId = useId();
  const baseId = id ?? autoId;
  const labelId = `${baseId}-label`;
  const hintId = hint ? `${baseId}-hint` : undefined;
  const errorId = error ? `${baseId}-error` : undefined;
  const invalid = error != null && error !== false;

  // Plain text from the first value the editor would rewrite on, for the field's life.
  const [plain, setPlain] = useState(false);
  const onPlain = useCallback(() => setPlain(true), []);
  const textarea = useRef<HTMLTextAreaElement>(null);

  // The surface registers itself once it has loaded; a focus asked for before then waits for it.
  const surface = useRef<SurfaceControl | null>(null);
  const pendingFocus = useRef<FocusOptions | null>(null);
  const focus = (options?: FocusOptions) => {
    if (plain) textarea.current?.focus(options);
    else if (surface.current) surface.current.focus(options);
    else pendingFocus.current = options ?? {};
  };
  useEffect(() => {
    if (!plain || !pendingFocus.current) return;
    textarea.current?.focus(pendingFocus.current);
    pendingFocus.current = null;
  }, [plain]);
  useImperativeHandle(ref, () => ({ focus }));

  // The editor takes the value through its control, so typing does not render it again; the latest
  // value also reaches an editor that loads after it changed.
  const latest = useRef(value);
  /**
   * Values the editor reported that the form has not rendered back yet. Typing can run ahead of
   * the form's renders: a value that comes back late is the editor's own, older text, not a new
   * value from outside, and loading it would undo the keys typed since.
   */
  const echoes = useRef<string[]>([]);
  useEffect(() => {
    const echo = echoes.current.indexOf(value);
    if (echo !== -1) {
      echoes.current = echoes.current.slice(echo + 1);
      return;
    }
    echoes.current = [];
    latest.current = value;
    surface.current?.load(value);
  }, [value]);
  const onChangeRef = useRef(onChange);
  const onPendingRef = useRef(onPending);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onPendingRef.current = onPending;
  });
  const pendingChanged = useCallback((pending: boolean) => onPendingRef.current?.(pending), []);
  const emit = useCallback((markdown: string) => {
    latest.current = markdown;
    // bounded, for a form that never renders the value back
    echoes.current = [...echoes.current.slice(-(MAX_ECHOES - 1)), markdown];
    onChangeRef.current(markdown);
  }, []);

  const onReady = useCallback((control: SurfaceControl | null) => {
    surface.current = control;
    if (!control) return;
    control.load(latest.current);
    if (pendingFocus.current) {
      control.focus(pendingFocus.current);
      pendingFocus.current = null;
    }
  }, []);

  if (plain) {
    const field = (
      <Textarea
        ref={textarea}
        id={baseId}
        className="md-editor__plain polvo-scroll"
        label={label}
        value={value}
        placeholder={placeholder}
        autosize
        rows={8}
        error={error}
        hint={
          <>
            {hint ? <>{hint} </> : null}
            {PLAIN_NOTE}
          </>
        }
        onChange={(e) => onChangeRef.current(e.target.value)}
      />
    );
    return className ? <div className={className}>{field}</div> : field;
  }

  return (
    <div className={["polvo-field", "md-editor-field", className].filter(Boolean).join(" ")}>
      {/* Not a <label>: the field is no form control. A click on it still focuses the editor. */}
      <span id={labelId} className="polvo-field__label" onClick={() => focus()}>
        {label}
      </span>
      <div className={invalid ? "md-editor md-editor--invalid" : "md-editor"}>
        <Suspense
          fallback={
            <div className="md-editor__loading">
              <SkeletonList rows={3} label="Loading the editor" />
            </div>
          }
        >
          <MarkdownEditorSurface
            id={baseId}
            initialValue={value}
            onChange={emit}
            onPending={pendingChanged}
            placeholder={placeholder}
            labelledBy={labelId}
            describedBy={[hintId, errorId].filter(Boolean).join(" ") || undefined}
            invalid={invalid}
            onReady={onReady}
            onPlain={onPlain}
          />
        </Suspense>
      </div>
      {hint ? (
        <span id={hintId} className="polvo-field__hint">
          {hint}
        </span>
      ) : null}
      {invalid ? (
        <span id={errorId} className="polvo-field__error">
          {error}
        </span>
      ) : null}
    </div>
  );
}
