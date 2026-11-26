import type { AttachmentDto } from "@polvo/shared";
import { ImageSquareIcon } from "@phosphor-icons/react/dist/csr/ImageSquare";
import { MicrophoneIcon } from "@phosphor-icons/react/dist/csr/Microphone";
import { PaperPlaneRightIcon } from "@phosphor-icons/react/dist/csr/PaperPlaneRight";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  FilePicker,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  Textarea,
  useToast,
} from "@polvo/ui";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { holdReload } from "../../lib/reloadGuard";
import { useIsPhone } from "../../lib/viewport";
import {
  COMMANDS,
  commandState,
  isRetiredNew,
  matchCommands,
  NEW_HINT,
  parseCommand,
  type Command,
  type CommandContext,
  type CommandId,
} from "./commands";
import { readDraft, writeDraft } from "./drafts";

/** At most this many pictures per message (the contract's limit). */
export const MAX_PICTURES = 4;

/** What the microphone says until there is a plugin that listens. */
export const VOICE_SOON = "Voice input is coming soon.";

/**
 * For this long after a send, the button that the send turned into Stop ignores being pressed, so
 * a double press on Send sends once and stops nothing. It looks like Stop the whole time.
 */
export const STOP_GUARD_MS = 600;

/** The time, read only when something is pressed or sent, never while drawing. */
const clock = () => Date.now();

/**
 * Whether what the box measured is more than one line of text. `line` and `padding` are the
 * box's computed line height and its top and bottom padding together; a line height that cannot
 * be read (no stylesheet, as in jsdom) never counts as wrapped.
 */
export function wraps(scrollHeight: number, line: number, padding: number): boolean {
  if (!Number.isFinite(line) || line <= 0) return false;
  return scrollHeight > (Number.isFinite(padding) ? padding : 0) + line * 1.5;
}

interface Pending {
  key: string;
  name: string;
  /** Local preview while it uploads, then the stored picture. */
  url: string;
  state: "uploading" | "ready" | "failed";
  id: string | null;
}

export interface ComposerProps {
  threadId: string;
  agentName: string;
  /** A run is going: sending queues, and the empty box's button is Stop. */
  running: boolean;
  /** Why nothing can be sent right now (a compaction), or null. The box stays typeable. */
  locked?: string | null;
  commands: CommandContext;
  /** Send a message. Rejects when it could not be sent (the text stays in the box). */
  onSend: (text: string, attachmentIds: string[]) => Promise<void>;
  /** Run a command. `note` is what was typed after it. */
  onCommand: (id: CommandId, note: string) => void;
  onStop: () => void;
  upload: (file: File) => Promise<AttachmentDto>;
  /** Called with the reason a picture could not be attached. */
  onUploadError: (message: string) => void;
  /** Text to put in the box from outside (a suggested first message). */
  seed?: { text: string; nonce: number } | null;
  autoFocus?: boolean;
}

/**
 * The message box.
 *
 * Rule while the agent is working: the box stays open. What you send waits its turn (it shows in
 * the conversation as "Waiting its turn" and can be removed) and goes to the agent when the
 * current task ends. Send and Stop are one button: Stop while a run is going and the box holds
 * nothing, Send as soon as there is something to send. `/stop` and "+" stop a run at any time.
 *
 * Two forms, one set of elements. A short line is one row: "+", the words, then the microphone
 * and Send (or Stop). Words that need a second line (or pictures) take the full width, and the
 * controls move to a row under them. The switch is `data-expanded` on the field, set from a
 * measurement, and CSS does the rest: nothing is mounted again, so focus, the caret and a
 * half-typed character stay where they are.
 *
 * "/" opens the commands; the "+" button holds the same commands for people who never type one.
 * On a phone the keyboard's Enter makes a new line and the button sends; with a real keyboard
 * Enter sends and Shift+Enter makes a new line.
 */
export function Composer({
  threadId,
  agentName,
  running,
  locked = null,
  commands,
  onSend,
  onCommand,
  onStop,
  upload,
  onUploadError,
  seed,
  autoFocus,
}: ComposerProps) {
  const phone = useIsPhone();
  const [text, setText] = useState(() => readDraft(threadId));
  const [pictures, setPictures] = useState<Pending[]>([]);
  const [sending, setSending] = useState(false);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const listId = useId();
  const { toast } = useToast();
  /** When the last message was sent (see STOP_GUARD_MS). */
  const sentAt = useRef(Number.NEGATIVE_INFINITY);

  /** The retired `/new` was typed: say what replaced it until the box changes again. */
  const [newHint, setNewHint] = useState(false);

  const change = (next: string) => {
    setText(next);
    setDismissed(false);
    if (next !== "") setNewHint(false);
    setActive(0);
    writeDraft(threadId, next);
  };

  // A suggestion picked outside lands in the box, ready to send or change.
  const [seeded, setSeeded] = useState<number | null>(null);
  if (seed && seed.nonce !== seeded) {
    setSeeded(seed.nonce);
    setText(seed.text);
  }
  useEffect(() => {
    if (!seed) return;
    writeDraft(threadId, seed.text);
    box.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce]);

  const matches = dismissed ? [] : matchCommands(text);
  const menuOpen = matches.length > 0;
  const activeIndex = Math.min(active, Math.max(0, matches.length - 1));
  const uploading = pictures.some((p) => p.state === "uploading");
  const ready = pictures.filter((p) => p.state === "ready" && p.id);
  const canSend = (text.trim() !== "" || ready.length > 0) && !uploading && !sending;

  // Nothing to send and a run going: the last button stops it. Blank space is nothing to send.
  const stops = running && text.trim() === "" && pictures.length === 0;

  // Unsent words or pictures: a new build waits for them instead of reloading over them.
  const unsent = text.trim() !== "" || pictures.length > 0 || sending;
  useEffect(() => (unsent ? holdReload() : undefined), [unsent]);

  // Pick the form and the height for what the box holds. The question is always the same one,
  // "does this fit on one line of the one-row form?", so it is asked in that form: asked at the
  // wider two-row width, a line that just wrapped would fit again and the box would flip back.
  const fit = () => {
    const el = box.current;
    const frame = field.current;
    if (!el || !frame) return;
    let rows = text.includes("\n") || pictures.length > 0;
    if (!rows && text !== "") {
      delete frame.dataset.expanded;
      el.style.height = "auto";
      const style = getComputedStyle(el);
      rows = wraps(
        el.scrollHeight,
        parseFloat(style.lineHeight),
        parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
      );
    }
    if (rows) frame.dataset.expanded = "true";
    else delete frame.dataset.expanded;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  const latestFit = useRef(fit);
  useLayoutEffect(() => {
    latestFit.current = fit;
  });
  useLayoutEffect(() => {
    latestFit.current();
  }, [text, pictures.length]);
  // A window that changes width asks again.
  useEffect(() => {
    const frame = field.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    let width = frame.clientWidth;
    const watch = new ResizeObserver(() => {
      if (frame.clientWidth === width) return;
      width = frame.clientWidth;
      latestFit.current();
    });
    watch.observe(frame);
    return () => watch.disconnect();
  }, []);

  const run = (command: Command, note = "") => {
    if (!commandState(command.id, commands).enabled) return;
    change("");
    onCommand(command.id, note);
    box.current?.focus();
  };

  const submit = async () => {
    if (locked) return;
    if (isRetiredNew(text) && pictures.length === 0) {
      change("");
      setNewHint(true);
      return;
    }
    const parsed = parseCommand(text);
    if (parsed && pictures.length === 0) {
      run(parsed.command, parsed.note);
      return;
    }
    if (!canSend) return;
    const sent = text;
    const kept = pictures;
    sentAt.current = clock();
    setSending(true);
    // Cleared at once so the next thought can be typed; put back if sending fails.
    change("");
    setPictures([]);
    try {
      await onSend(
        sent.trim(),
        ready.map((p) => p.id!),
      );
    } catch {
      setText((now) => (now === "" ? sent : now));
      writeDraft(threadId, sent);
      setPictures((now) => (now.length === 0 ? kept : now));
    } finally {
      setSending(false);
    }
  };

  const attach = (files: File[]) => {
    const room = MAX_PICTURES - pictures.length;
    if (files.length > room)
      onUploadError(`A message takes up to ${MAX_PICTURES} pictures. The rest were left out.`);
    for (const f of files.slice(0, Math.max(0, room))) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const preview = typeof URL.createObjectURL === "function" ? URL.createObjectURL(f) : "";
      setPictures((now) => [
        ...now,
        { key, name: f.name, url: preview, state: "uploading", id: null },
      ]);
      upload(f).then(
        (saved) =>
          setPictures((now) =>
            now.map((p) =>
              p.key === key ? { ...p, state: "ready", id: saved.id, url: saved.url } : p,
            ),
          ),
        (err: unknown) => {
          setPictures((now) => now.filter((p) => p.key !== key));
          onUploadError(err instanceof Error ? err.message : "That picture could not be attached.");
        },
      );
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (menuOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = matches[activeIndex];
        if (picked) run(picked);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !phone) {
      e.preventDefault();
      void submit();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length === 0) return;
    e.preventDefault();
    attach(files);
  };

  const activeId = menuOpen ? `${listId}-${matches[activeIndex]?.id}` : undefined;

  return (
    <form
      className="composer"
      data-testid="composer"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div ref={field} className={`composer__field${menuOpen ? " has-commands" : ""}`}>
        {menuOpen ? (
          <ul className="slash polvo-scroll" id={listId} role="listbox" aria-label="Commands">
            {matches.map((c, i) => {
              const state = commandState(c.id, commands);
              return (
                <li
                  key={c.id}
                  id={`${listId}-${c.id}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  aria-disabled={!state.enabled}
                  className={`slash__item${i === activeIndex ? " is-active" : ""}${state.enabled ? "" : " is-off"}`}
                  // Keep the caret in the box: the tap picks, it does not move focus.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run(c)}
                  onMouseEnter={() => setActive(i)}
                >
                  <span className="slash__name">{c.name}</span>
                  <span className="slash__text">
                    <span className="slash__label">{c.label}</span>
                    <span className="slash__desc">{state.why ?? c.description}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
        {pictures.length > 0 ? (
          <ul className="composer__pictures" role="list" aria-label="Pictures to send">
            {pictures.map((p) => (
              <li key={p.key} className={`composer__picture is-${p.state}`}>
                {p.url ? <img src={p.url} alt={p.name} /> : <span>{p.name}</span>}
                {p.state === "uploading" ? <span className="chat-sr">Uploading {p.name}</span> : null}
                <IconButton
                  size="sm"
                  variant="secondary"
                  className="composer__picture-remove"
                  icon={<Icon icon={XIcon} size={14} />}
                  aria-label={`Remove ${p.name}`}
                  onClick={() => setPictures((now) => now.filter((x) => x.key !== p.key))}
                />
              </li>
            ))}
          </ul>
        ) : null}
        <Menu
          aria-label="Attach and commands"
          placement="top-start"
          trigger={(p) => (
            <IconButton
              {...p}
              type="button"
              className="composer__control composer__plus"
              icon={<Icon icon={PlusIcon} />}
              aria-label="Attach and commands"
            />
          )}
        >
          <MenuItem
            icon={<Icon icon={ImageSquareIcon} />}
            disabled={pictures.length >= MAX_PICTURES}
            onSelect={() => file.current?.click()}
          >
            Attach a picture
          </MenuItem>
          <MenuSeparator />
          {COMMANDS.map((c) => {
            const state = commandState(c.id, commands);
            return (
              <MenuItem
                key={c.id}
                className="command-item"
                disabled={!state.enabled}
                onSelect={() => run(c)}
              >
                <span className="command-item__label">{c.label}</span>
                <span className="command-item__desc">{state.why ?? c.description}</span>
              </MenuItem>
            );
          })}
        </Menu>
        <Textarea
          ref={box}
          className="composer__box"
          aria-label="Message"
          placeholder={`Message ${agentName}`}
          autosize
          rows={1}
          value={text}
          autoFocus={autoFocus}
          enterKeyHint={phone ? "enter" : "send"}
          aria-controls={menuOpen ? listId : undefined}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <div className="composer__actions">
          <IconButton
            type="button"
            className="composer__control composer__mic"
            icon={<Icon icon={MicrophoneIcon} />}
            aria-label="Voice input"
            onClick={() => toast({ id: "voice-input", title: VOICE_SOON })}
          />
          {/* One button in the last place. Send is sky: it starts a conversation, it does not
              give consent. With a run going and nothing to send it is Stop: flame, an outline of
              the same size, quiet until pressed. It is the same element either way, so the swap
              takes focus from nowhere, and it happens once, when the box fills or empties. */}
          {stops ? (
            <IconButton
              key="primary"
              type="button"
              className="composer__control composer__stop"
              variant="danger"
              icon={<Icon icon={StopIcon} weight="fill" />}
              aria-label="Stop"
              onClick={() => {
                if (clock() - sentAt.current >= STOP_GUARD_MS) onStop();
              }}
            />
          ) : (
            <IconButton
              key="primary"
              type="submit"
              className="composer__control composer__send"
              variant="sky"
              icon={<Icon icon={PaperPlaneRightIcon} weight="fill" />}
              aria-label="Send"
              disabled={!!locked || (!canSend && !parseCommand(text))}
            />
          )}
        </div>
      </div>
      {locked ? (
        <p className="composer__hint" role="status">
          {locked}
        </p>
      ) : newHint ? (
        <p className="composer__hint" role="status" data-testid="new-hint">
          {NEW_HINT}
        </p>
      ) : running ? (
        <p className="composer__hint">
          {agentName} is working. What you send now waits its turn.
        </p>
      ) : null}
      <FilePicker
        ref={file}
        className="composer__file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        inputLabel="Attach a picture"
        onFiles={attach}
      >
        Attach a picture
      </FilePicker>
    </form>
  );
}
