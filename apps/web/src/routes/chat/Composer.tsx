import type { AttachmentDto, DictationStatus } from "@polvo/shared";
import { MAX_DICTATION_MS } from "@polvo/shared";
import { ImageSquareIcon } from "@phosphor-icons/react/dist/csr/ImageSquare";
import { MicrophoneIcon } from "@phosphor-icons/react/dist/csr/Microphone";
import { PaperPlaneRightIcon } from "@phosphor-icons/react/dist/csr/PaperPlaneRight";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  Button,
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

import { dictationRefusalOf, errorMessage, type DictationUnavailable } from "../../api";
import { holdReload } from "../../lib/reloadGuard";
import { useIsPhone } from "../../lib/viewport";
import {
  COMMANDS,
  commandState,
  isRetiredNew,
  matchCommands,
  parseCommand,
  type Command,
  type CommandContext,
  type CommandId,
} from "./commands";
import {
  composerPlaceholder,
  composerStatus,
  type ComposerLock,
  type ComposerState,
} from "./composerStatus";
import {
  elapsedLabel,
  insertWords,
  MicError,
  MIC_PROBLEMS,
  startRecording,
  type Recording,
} from "./dictation";
import { readDraft, writeDraft } from "./drafts";
import { matchSkills, skillToken, type SkillCommand } from "./skillCommands";

/** At most this many pictures per message (the contract's limit). */
export const MAX_PICTURES = 4;

/** What the microphone says when the space cannot write out a recording, by why. */
export const VOICE_UNAVAILABLE: Record<
  DictationUnavailable,
  { title: string; description: string }
> = {
  off: {
    title: "Voice input needs the Voice calls plugin.",
    description: "Switch it on in its settings, then try again.",
  },
  no_api_key: {
    title: "Voice input needs an ElevenLabs API key.",
    description: "Add it in the Voice calls plugin's settings, then try again.",
  },
};

/** What the composer says when a recording held no words. */
export const NOTHING_HEARD = "Nothing was heard. Try again, a little closer to the microphone.";

/** A row of the "/" list: one of the app's commands, or one of the agent's skills. */
type SlashItem = { kind: "command"; command: Command } | { kind: "skill"; skill: SkillCommand };

/** The microphone's states: asking for it, recording, writing the recording out. */
type Mic = "idle" | "starting" | "recording" | "writing";

/** The microphone's side of the composer: what the space allows and the round trip to the server. */
export interface VoiceInput {
  /** Whether a recording can be written out here. Null while not known: a press tries anyway. */
  status: DictationStatus | null;
  /** The words of one recording; empty when nothing was heard. */
  transcribe: (audio: Blob) => Promise<string>;
  /** Opens the Voice calls plugin's settings. */
  openSettings: () => void;
  /**
   * Why the microphone cannot record now, in plain words (a voice call has it), or null. The
   * button stays in the tab order and says why when pressed.
   */
  busy?: string | null;
}

/**
 * For this long after a send, the button that the send turned into Stop ignores being pressed, so
 * a double press on Send sends once and stops nothing. It looks like Stop the whole time.
 */
export const STOP_GUARD_MS = 600;

/**
 * The longest a send waits for a call's write-up (`ComposerProps.writingUp`) before it goes
 * anyway: Polvo gives the summary 20 s, and the hang-up a little more.
 */
export const WRITE_UP_WAIT_MS = 25_000;

/** Settles when `p` does, or after `ms`, whichever comes first. */
function settledWithin(p: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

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
  /**
   * Why nothing can be sent right now (a compaction), or null. The box stays typeable and says
   * why in its placeholder (the short version) and aloud (the full one).
   */
  locked?: ComposerLock | null;
  commands: CommandContext;
  /**
   * The agent's skills, offered after "/" below the app's commands. A picked skill goes in the
   * box as "/<name> " and is sent to the agent as typed; one at the start of the box is marked.
   */
  skills?: readonly SkillCommand[];
  /** Send a message. Rejects when it could not be sent (the text stays in the box). */
  onSend: (text: string, attachmentIds: string[]) => Promise<void>;
  /** Run a command. `note` is what was typed after it. */
  onCommand: (id: CommandId, note: string) => void;
  onStop: () => void;
  upload: (file: File) => Promise<AttachmentDto>;
  /** Called with the reason a picture could not be attached. */
  onUploadError: (message: string) => void;
  /** The microphone: record, then the words land in the box. Nothing is sent by it. */
  voice: VoiceInput;
  /** Text to put in the box from outside (a suggested first message). */
  seed?: { text: string; nonce: number } | null;
  autoFocus?: boolean;
  /**
   * A call from this chat was just hung up and Polvo is still writing it up: a message sent now
   * waits for that (at most WRITE_UP_WAIT_MS), so the agent reads the call's card first.
   */
  writingUp?: Promise<void> | null;
}

/**
 * The message box.
 *
 * Rule while the agent is working: the box stays open. What you send waits its turn (it shows in
 * the conversation as "Waiting its turn" and can be removed) and goes to the agent when the
 * current task ends. Send and Stop are one button: Stop while a run is going and the box holds
 * nothing, Send as soon as there is something to send. `/stop` and "+" stop a run at any time.
 *
 * The box's short statuses (why sending is locked, what replaced `/new`, a recording being
 * written out, the agent working) are its placeholder, one at a time, never a line under it:
 * `composerStatus` picks the sentence, with a short version for the placeholder where the full
 * one, which a screen reader hears, would be cut at phone width. Under the box stand only the two things that are more than
 * a sentence: the recording's controls and a held message's words.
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
 *
 * The microphone records until it is pressed again ("Add to message") or the recording is
 * cancelled, then sends the recording once and puts the words at the caret. It never sends a
 * message: the words wait in the box like typed ones.
 */
export function Composer({
  threadId,
  agentName,
  running,
  locked = null,
  commands,
  skills = [],
  onSend,
  onCommand,
  onStop,
  upload,
  onUploadError,
  voice,
  seed,
  autoFocus,
  writingUp = null,
}: ComposerProps) {
  const phone = useIsPhone();
  const [text, setText] = useState(() => readDraft(threadId));
  const [pictures, setPictures] = useState<Pending[]>([]);
  const [sending, setSending] = useState(false);
  /** A sent message held until the call's write-up is done. */
  const [held, setHeld] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const listId = useId();
  const skillsHeadingId = useId();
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

  // ---- the microphone ----
  const [mic, setMic] = useState<Mic>("idle");
  const [elapsed, setElapsed] = useState(0);
  const recording = useRef<Recording | null>(null);
  const recordingSince = useRef(0);
  /** Where the caret goes once words from a recording are in the box. */
  const caretAfter = useRef<number | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Leaving the chat drops a recording in progress and lets the microphone go.
      recording.current?.cancel();
      recording.current = null;
    };
  }, []);
  // A recording belongs to the chat it started in. Switching to another chat (or tab) without
  // leaving this box drops it the same way, and a write-out still on its way lands nowhere.
  const chat = useRef(threadId);
  useEffect(() => {
    if (chat.current === threadId) return;
    chat.current = threadId;
    recording.current?.cancel();
    recording.current = null;
  }, [threadId]);
  const [micChat, setMicChat] = useState(threadId);
  if (micChat !== threadId) {
    setMicChat(threadId);
    setMic("idle");
  }
  /** Still mounted, and still in the chat `from` was. */
  const stillIn = (from: string) => mounted.current && chat.current === from;
  // A voice call that starts takes the microphone: a recording going (or about to) is dropped the
  // same way, with nothing written out.
  const busyNow = useRef(voice.busy);
  useLayoutEffect(() => {
    busyNow.current = voice.busy;
  });
  useEffect(() => {
    if (!voice.busy) return;
    recording.current?.cancel();
    recording.current = null;
  }, [voice.busy]);
  const [busyShown, setBusyShown] = useState(!!voice.busy);
  if (busyShown !== !!voice.busy) {
    setBusyShown(!!voice.busy);
    if (voice.busy && (mic === "recording" || mic === "starting")) setMic("idle");
  }

  const unavailable = (reason: DictationUnavailable) =>
    toast({
      id: "voice-input",
      ...VOICE_UNAVAILABLE[reason],
      action: { label: "Open settings", onClick: voice.openSettings },
    });

  /** The words go where the caret is (over a selection), spaced from what is there. */
  const insert = (words: string) => {
    const el = box.current;
    const now = el ? el.value : text;
    const start = el ? el.selectionStart : now.length;
    const end = el ? el.selectionEnd : now.length;
    const next = insertWords(now, start, end, words);
    caretAfter.current = next.caret;
    change(next.text);
  };

  const startMic = async () => {
    if (voice.status && !voice.status.available) {
      unavailable(voice.status.reason ?? "off");
      return;
    }
    const from = chat.current;
    setMic("starting");
    try {
      const r = await startRecording();
      if (!stillIn(from)) {
        r.cancel();
        return;
      }
      if (busyNow.current) {
        r.cancel();
        setMic("idle");
        return;
      }
      recording.current = r;
      recordingSince.current = clock();
      setElapsed(0);
      setMic("recording");
    } catch (err) {
      if (!stillIn(from)) return;
      setMic("idle");
      const message = err instanceof MicError ? err.message : MIC_PROBLEMS.failed;
      toast({ id: "voice-input", title: message, variant: "danger" });
    }
  };

  /** Stop, send the recording once, and put the words in the box. */
  const finishMic = async () => {
    const r = recording.current;
    if (!r) return;
    const from = chat.current;
    recording.current = null;
    setMic("writing");
    try {
      const audio = await r.stop();
      const words = audio.size > 0 ? (await voice.transcribe(audio)).trim() : "";
      if (!stillIn(from)) return;
      if (words === "") toast({ id: "voice-input", title: NOTHING_HEARD });
      else insert(words);
    } catch (err) {
      if (!stillIn(from)) return;
      const reason = dictationRefusalOf(err);
      if (reason) unavailable(reason);
      else
        toast({
          id: "voice-input",
          title: errorMessage(err, "The recording could not be written out. Try again."),
          variant: "danger",
        });
    } finally {
      if (stillIn(from)) {
        setMic("idle");
        box.current?.focus();
      }
    }
  };

  const cancelMic = () => {
    recording.current?.cancel();
    recording.current = null;
    setMic("idle");
    box.current?.focus();
  };

  const pressMic = () => {
    if (mic === "idle" && voice.busy) {
      toast({ id: "voice-input", title: voice.busy });
      return;
    }
    if (mic === "idle") void startMic();
    else if (mic === "recording") void finishMic();
  };

  // The time recorded so far, and a stop of its own at the longest a recording may be.
  const latestFinish = useRef(finishMic);
  useLayoutEffect(() => {
    latestFinish.current = finishMic;
  });
  useEffect(() => {
    if (mic !== "recording") return;
    const tick = setInterval(() => {
      const ms = clock() - recordingSince.current;
      setElapsed(ms);
      if (ms >= MAX_DICTATION_MS) void latestFinish.current();
    }, 250);
    return () => clearInterval(tick);
  }, [mic]);

  // Words from a recording: the caret goes after them, in the box.
  useLayoutEffect(() => {
    const at = caretAfter.current;
    const el = box.current;
    if (at === null || !el) return;
    caretAfter.current = null;
    el.focus();
    el.setSelectionRange(at, at);
  }, [text]);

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

  const matches: SlashItem[] = dismissed
    ? []
    : [
        ...matchCommands(text).map((command): SlashItem => ({ kind: "command", command })),
        ...matchSkills(text, skills).map((skill): SlashItem => ({ kind: "skill", skill })),
      ];
  const firstSkill = matches.findIndex((m) => m.kind === "skill");
  const token = skillToken(text, skills);
  const mirror = useRef<HTMLDivElement>(null);
  // The mark follows the box's text when the box has scrolled (a long message, then a skill).
  const tokenLength = token?.length ?? 0;
  useLayoutEffect(() => {
    if (mirror.current && box.current)
      mirror.current.style.transform = `translateY(${-box.current.scrollTop}px)`;
  }, [tokenLength, text]);
  const menuOpen = matches.length > 0;
  const activeIndex = Math.min(active, Math.max(0, matches.length - 1));
  const uploading = pictures.some((p) => p.state === "uploading");
  const ready = pictures.filter((p) => p.state === "ready" && p.id);
  const canSend = (text.trim() !== "" || ready.length > 0) && !uploading && !sending;

  // Nothing to send and a run going: the last button stops it. Blank space is nothing to send.
  const stops = running && text.trim() === "" && pictures.length === 0;

  // Unsent words or pictures, or a recording: a new build waits for them instead of reloading
  // over them.
  const unsent = text.trim() !== "" || pictures.length > 0 || sending || mic !== "idle";
  useEffect(() => (unsent ? holdReload() : undefined), [unsent]);
  // A message held for the call's write-up is only in memory (its draft was cleared when it was
  // sent): closing or reloading the tab now asks first, with the browser's own leave prompt.
  const holding = held !== null;
  useEffect(() => {
    if (!holding) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers show the prompt only for a set returnValue.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [holding]);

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

  /** A skill goes in the box, then a space for what to ask of it. Nothing is sent. */
  const pickSkill = (skill: SkillCommand) => {
    const next = `/${skill.name} `;
    caretAfter.current = next.length;
    change(next);
    box.current?.focus();
  };

  const pick = (item: SlashItem) => {
    if (item.kind === "command") run(item.command);
    else pickSkill(item.skill);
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
    const wait = writingUp;
    sentAt.current = clock();
    setSending(true);
    // Cleared at once so the next thought can be typed; put back if sending fails.
    change("");
    setPictures([]);
    try {
      if (wait) {
        setHeld(sent.trim());
        try {
          await settledWithin(wait, WRITE_UP_WAIT_MS);
        } finally {
          setHeld(null);
        }
      }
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
        if (picked) pick(picked);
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

  const itemId = (item: SlashItem) =>
    item.kind === "command" ? `${listId}-${item.command.id}` : `${listId}-skill-${item.skill.name}`;
  const activeItem = matches[activeIndex];
  const activeId = menuOpen && activeItem ? itemId(activeItem) : undefined;

  const state: ComposerState = {
    agentName,
    holding,
    locked,
    newHint,
    writingOut: mic === "writing",
    running,
  };
  const status = composerStatus(state);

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
            {(() => {
              const shared = (item: SlashItem, i: number) =>
                ({
                  id: itemId(item),
                  role: "option",
                  "aria-selected": i === activeIndex,
                  // Keep the caret in the box: the tap picks, it does not move focus.
                  onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault(),
                  onClick: () => pick(item),
                  onMouseEnter: () => setActive(i),
                }) as const;
              const commandRows = matches.flatMap((item, i) => {
                if (item.kind !== "command") return [];
                const c = item.command;
                const state = commandState(c.id, commands);
                return [
                  <li
                    key={itemId(item)}
                    {...shared(item, i)}
                    aria-disabled={!state.enabled}
                    className={`slash__item${i === activeIndex ? " is-active" : ""}${state.enabled ? "" : " is-off"}`}
                  >
                    <span className="slash__name">{c.name}</span>
                    <span className="slash__text">
                      <span className="slash__label">{c.label}</span>
                      <span className="slash__desc">{state.why ?? c.description}</span>
                    </span>
                  </li>,
                ];
              });
              // The skills, after the commands, in a group named by its heading: a screen reader
              // says they are the agent's, not more of the app's commands.
              const skillRows = matches.flatMap((item, i) => {
                if (item.kind !== "skill") return [];
                const s = item.skill;
                return [
                  <div
                    key={itemId(item)}
                    {...shared(item, i)}
                    className={`slash__item slash__item--skill${i === activeIndex ? " is-active" : ""}`}
                  >
                    <span className="slash__name">/{s.name}</span>
                    <span className="slash__desc">{s.description}</span>
                  </div>,
                ];
              });
              return (
                <>
                  {commandRows}
                  {firstSkill >= 0 ? (
                    <li className="slash__entry" role="group" aria-labelledby={skillsHeadingId}>
                      <span className="slash__group" id={skillsHeadingId}>
                        {agentName}'s skills
                      </span>
                      {skillRows}
                    </li>
                  ) : null}
                </>
              );
            })()}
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
        <div className="composer__box-wrap">
        {/* The skill typed at the start, marked: a fill drawn behind the box's own text, at the
            same place, so the words stay the textarea's (caret, selection, spelling). */}
        {token ? (
          <div ref={mirror} className="composer__mirror" aria-hidden="true">
            <mark className="composer__token" data-testid="skill-token">
              {text.slice(0, token.length)}
            </mark>
          </div>
        ) : null}
        <Textarea
          ref={box}
          className="composer__box"
          aria-label="Message"
          placeholder={composerPlaceholder(state)}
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
          onScroll={(e) => {
            if (mirror.current)
              mirror.current.style.transform = `translateY(${-e.currentTarget.scrollTop}px)`;
          }}
        />
        </div>
        <div className="composer__actions">
          {/* Sky while it records: work in motion, as Send is. Not flame (nothing failed, and
              Cancel takes it back) and not lime (it is not waiting on the owner to decide). */}
          <IconButton
            type="button"
            className="composer__control composer__mic"
            variant={mic === "recording" ? "sky" : "ghost"}
            icon={<Icon icon={MicrophoneIcon} weight={mic === "recording" ? "fill" : undefined} />}
            aria-label="Voice input"
            aria-pressed={mic === "recording"}
            {...(voice.busy && mic === "idle"
              ? { "aria-disabled": true, title: voice.busy }
              : {})}
            loading={mic === "starting" || mic === "writing"}
            onClick={pressMic}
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
              // With words in the box the placeholder is out of sight: the button says why too.
              title={locked?.reason}
            />
          )}
        </div>
      </div>
      {/* A placeholder is not read out when it changes: this says the status aloud. */}
      <span className="chat-sr" role="status" data-testid="composer-status">
        {mic === "recording"
          ? "Recording. Press Voice input again to add the words to your message."
          : status?.announced
            ? status.words
            : ""}
      </span>
      {mic === "recording" ? (
        <div className="composer__recording" data-testid="recording">
          <span className="composer__recording-dot" aria-hidden="true" />
          <span className="composer__recording-label">Listening</span>
          <span className="composer__recording-time" aria-hidden="true">
            {elapsedLabel(elapsed)}
          </span>
          <Button size="sm" variant="secondary" onClick={() => void finishMic()}>
            Add to message
          </Button>
          <Button size="sm" variant="ghost" onClick={cancelMic}>
            Cancel
          </Button>
        </div>
      ) : null}
      {held !== null ? (
        <p className="composer__hint composer__held" role="status" data-testid="writing-up">
          {held ? <span className="composer__held-text">{held}</span> : null}
          <span>Writing up the call…</span>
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
