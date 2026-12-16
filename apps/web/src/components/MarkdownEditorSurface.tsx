import { CodeIcon } from "@phosphor-icons/react/dist/csr/Code";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { ListNumbersIcon } from "@phosphor-icons/react/dist/csr/ListNumbers";
import { TextBIcon } from "@phosphor-icons/react/dist/csr/TextB";
import { TextHIcon } from "@phosphor-icons/react/dist/csr/TextH";
import { TextItalicIcon } from "@phosphor-icons/react/dist/csr/TextItalic";
import { Icon, IconButton, type IconGlyph } from "@polvo/ui";
import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorContent, useEditor, useEditorState, type UseEditorOptions } from "@tiptap/react";
import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { holdsAsWritten, markdownExtensions } from "../lib/markdownEditor";

/** What the field's handle reaches once the editor has loaded. */
export interface SurfaceControl {
  focus(options?: FocusOptions): void;
  /** Show this markdown, unless it is what the editor already holds; reports no change. */
  load(markdown: string): void;
}

/**
 * Focus the editor's text, when there is a view to focus it with: there is none before the editor
 * is mounted and after it is destroyed (`isDestroyed` says both, tiptap's own words), and reading
 * `view.dom` then throws into the route's error boundary (#462).
 */
export function focusEditor(
  editor: Pick<Editor, "isDestroyed" | "view">,
  options?: FocusOptions,
): void {
  if (editor.isDestroyed) return;
  editor.view.dom.focus(options);
}

interface Tool {
  label: string;
  icon: IconGlyph;
  isOn: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
}

/** The toolbar: what a phone has no shortcut for. Keyboard users also have Mod-B, Mod-I and `## `. */
const TOOLS: Tool[] = [
  {
    label: "Bold",
    icon: TextBIcon,
    isOn: (e) => e.isActive("bold"),
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  {
    label: "Italic",
    icon: TextItalicIcon,
    isOn: (e) => e.isActive("italic"),
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
  {
    label: "Heading",
    icon: TextHIcon,
    isOn: (e) => e.isActive("heading"),
    run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    label: "Bulleted list",
    icon: ListBulletsIcon,
    isOn: (e) => e.isActive("bulletList"),
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    label: "Numbered list",
    icon: ListNumbersIcon,
    isOn: (e) => e.isActive("orderedList"),
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    label: "Code",
    icon: CodeIcon,
    isOn: (e) => e.isActive("code"),
    run: (e) => e.chain().focus().toggleCode().run(),
  },
];

/**
 * The formatting buttons: one stop in the tab order, arrows move between them (a toolbar).
 * Pressing one never takes the caret out of the text.
 */
function Toolbar({ editor, controls }: { editor: Editor; controls: string }) {
  const on = useEditorState({ editor, selector: ({ editor: e }) => TOOLS.map((t) => t.isOn(e)) });
  const [current, setCurrent] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = TOOLS.length - 1;
    const to =
      event.key === "ArrowRight"
        ? current === last
          ? 0
          : current + 1
        : event.key === "ArrowLeft"
          ? current === 0
            ? last
            : current - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (to === null) return;
    event.preventDefault();
    setCurrent(to);
    buttons.current[to]?.focus();
  };

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      aria-controls={controls}
      className="md-editor__toolbar"
      onKeyDown={onKeyDown}
    >
      {TOOLS.map((tool, i) => (
        <IconButton
          key={tool.label}
          ref={(el) => {
            buttons.current[i] = el;
          }}
          size="sm"
          className="md-editor__tool"
          icon={<Icon icon={tool.icon} />}
          aria-label={tool.label}
          aria-pressed={on?.[i] ?? false}
          tabIndex={i === current ? 0 : -1}
          onFocus={() => setCurrent(i)}
          // keep the caret (and the selection) in the text
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => tool.run(editor)}
        />
      ))}
    </div>
  );
}

/** The field's placeholder, while the text is empty. Its own component: see `Surface`. */
function Placeholder({ editor, text }: { editor: Editor; text: string }) {
  const empty = useEditorState({ editor, selector: ({ editor: e }) => e.isEmpty });
  return empty ? (
    <p className="md-editor__placeholder" aria-hidden="true">
      {text}
    </p>
  ) : null;
}

interface SurfaceProps {
  id: string;
  /** Read once, when the editor is made; a later value arrives through `SurfaceControl.load`. */
  initialValue: string;
  onChange: (markdown: string) => void;
  /** An edit is waiting to be reported (long documents only), or no longer is. */
  onPending: (pending: boolean) => void;
  placeholder: string | undefined;
  labelledBy: string;
  describedBy: string | undefined;
  invalid: boolean;
  onReady: (control: SurfaceControl | null) => void;
  /** The value is one the editor would rewrite (`holdsAsWritten`): show it as plain text. */
  onPlain: () => void;
}

/**
 * Up to this size the markdown is written back on every change (a millisecond or two). Above it,
 * once typing pauses for `SETTLE_MS`, and at once when the field loses focus: 50,000 characters
 * take tens of milliseconds to write, too long for every key.
 */
const EAGER_UP_TO = 8_000;
const SETTLE_MS = 150;

/**
 * The Tiptap host. It renders as seldom as it can: every render of a `useEditor` host hands the
 * options back to the editor a moment later, which rewrites the selection under the caret (between
 * two keystrokes, or mid-composition on a phone keyboard). So the value comes and goes through
 * `SurfaceControl` and callbacks, not props, and what follows the editor's state (toolbar,
 * placeholder) renders in children.
 */
function Surface({
  id,
  initialValue,
  onChange,
  onPending,
  placeholder,
  labelledBy,
  describedBy,
  invalid,
  onReady,
  onPlain,
}: SurfaceProps) {
  /** The value the editor is made from. */
  const firstValue = useRef(initialValue);
  /** The value this editor last reported or loaded, so it is not loaded again. */
  const current = useRef(initialValue);
  /**
   * The last value that came from outside and the document it made. Editing back to that
   * document gives back that exact value, not its re-spelling: undo leaves the form unchanged.
   */
  const baseline = useRef<{ markdown: string; doc: ProseMirrorNode | null }>({
    markdown: initialValue,
    doc: null,
  });
  const onChangeRef = useRef(onChange);
  const onPendingRef = useRef(onPending);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onPendingRef.current = onPending;
  });

  const contentId = `${id}-content`;
  const attributes: Record<string, string> = {
    id: contentId,
    role: "textbox",
    "aria-multiline": "true",
    "aria-labelledby": labelledBy,
    class: "md-editor__content polvo-md",
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    ...(invalid ? { "aria-invalid": "true" } : {}),
    ...(placeholder ? { "aria-placeholder": placeholder } : {}),
  };
  const attributesRef = useRef(attributes);

  const exit = useRef<HTMLSpanElement>(null);
  const editorRef = useRef<Editor | null>(null);

  /**
   * A report waiting for typing to pause (long documents only). The field says when one starts
   * and when none is left, so a form counts the edit as unsaved from its first key: leaving
   * before the report (a back swipe gives no blur) still asks first.
   */
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setPending = (timer: ReturnType<typeof setTimeout> | null) => {
    const was = pending.current !== null;
    if (pending.current !== null) clearTimeout(pending.current);
    pending.current = timer;
    if (was !== (timer !== null)) onPendingRef.current(timer !== null);
  };
  const report = (markdown: string) => {
    current.current = markdown;
    onChangeRef.current(markdown);
  };
  /** Report the waiting change now: on blur, and before the field goes. */
  const flush = () => {
    if (pending.current === null) return;
    const ed = editorRef.current;
    if (ed && !ed.isDestroyed) report(ed.getMarkdown());
    setPending(null);
  };

  // Made once for the editor's life; what changes is read through refs.
  const [options] = useState((): UseEditorOptions => ({
    extensions: markdownExtensions(),
    content: initialValue,
    contentType: "markdown",
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: () => attributesRef.current,
      handleKeyDown: (_view, event) => {
        if (event.key !== "Escape") return false;
        // Out of the text, onto a stop after it: the next Tab goes on to the next control.
        exit.current?.focus({ preventScroll: true });
        return true;
      },
      // Pasted text is markdown (an instructions draft from elsewhere), not literal asterisks.
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain");
        const ed = editorRef.current;
        if (!text || !ed || view.state.selection.$from.parent.type.spec.code) return false;
        ed.commands.insertContent(text, { contentType: "markdown" });
        return true;
      },
      // Copied text is the markdown of the selection, so it pastes back the same anywhere.
      clipboardTextSerializer: (slice) => {
        const json = slice.content.toJSON() as JSONContent[] | null;
        const manager = editorRef.current?.markdown;
        if (!manager || !json) return slice.content.textBetween(0, slice.content.size, "\n\n");
        const content = slice.content.firstChild?.isInline
          ? [{ type: "paragraph", content: json }]
          : json;
        return manager.serialize({ type: "doc", content });
      },
    },
    onUpdate: ({ editor: changed }) => {
      const { markdown, doc } = baseline.current;
      // Back to the document that came in: its exact value, so the form reads unchanged.
      if (doc && changed.state.doc.eq(doc)) {
        report(markdown);
        return setPending(null);
      }
      if (changed.state.doc.content.size <= EAGER_UP_TO) {
        report(changed.getMarkdown());
        return setPending(null);
      }
      setPending(
        setTimeout(() => {
          if (!changed.isDestroyed) report(changed.getMarkdown());
          setPending(null);
        }, SETTLE_MS),
      );
    },
    onBlur: () => flush(),
  }));
  const editor = useEditor(options);

  // The label, the notes and the invalid state follow the field's props.
  const attrKey = JSON.stringify(attributes);
  useEffect(() => {
    attributesRef.current = JSON.parse(attrKey) as Record<string, string>;
    // ProseMirror reads the attributes again on its next update.
    if (editor && !editor.isDestroyed) editor.view.setProps({});
  }, [editor, attrKey]);

  // Before paint, so a value shown as plain text never flashes formatted first.
  useLayoutEffect(() => {
    if (!editor) return;
    const codec = editor.markdown;
    // The editor this field holds, which is not always the first one made (StrictMode mounts
    // twice, and `onCreate` can name the editor that was thrown away). A new one is as it was
    // made: `initialValue`, unedited.
    if (editorRef.current !== editor) {
      editorRef.current = editor;
      baseline.current = { markdown: firstValue.current, doc: editor.state.doc };
      current.current = firstValue.current;
      if (codec && !holdsAsWritten(firstValue.current, codec)) {
        onPlain();
        return;
      }
    }
    onReady({
      // The handle outlives the editor (a form keeps it until `onReady(null)`), so it is a no-op
      // once there is no view left to focus, never an error.
      focus: (focusOptions) => focusEditor(editor, focusOptions),
      // A new value from outside (a suggestion taken, an undo, a style line): load it, quietly.
      load: (markdown) => {
        if (markdown === current.current || editor.isDestroyed) return;
        // The value from outside replaces the edit that was waiting.
        setPending(null);
        current.current = markdown;
        if (codec && !holdsAsWritten(markdown, codec)) {
          onPlain();
          return;
        }
        editor.commands.setContent(markdown, { contentType: "markdown", emitUpdate: false });
        baseline.current = { markdown, doc: editor.state.doc };
      },
    });
    return () => onReady(null);
    // `setPending` and `onPlain` only touch refs and stable state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, onReady]);

  // A change still waiting is reported before the field goes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => flush(), []);

  if (!editor) return null;
  return (
    <>
      <Toolbar editor={editor} controls={contentId} />
      <div className="md-editor__scroll polvo-scroll">
        {placeholder ? <Placeholder editor={editor} text={placeholder} /> : null}
        <EditorContent editor={editor} />
      </div>
      <span ref={exit} tabIndex={-1} className="md-editor__exit" />
    </>
  );
}

/**
 * The editing surface of `MarkdownEditor`, in its own chunk. Tiptap with the markdown of
 * `lib/markdownEditor.ts`; the value in and out is a markdown string. A new `initialValue` alone
 * does not render it (see `Surface`).
 */
export const MarkdownEditorSurface = memo(Surface, (before, after) =>
  (Object.keys(after) as (keyof SurfaceProps)[]).every(
    (key) => key === "initialValue" || before[key] === after[key],
  ),
);
