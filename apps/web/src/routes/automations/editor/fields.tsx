// The pieces a step's settings are made of: text that can hold earlier results (as readable
// chips), the schedule builder, pickers for agents, workspaces and tools, and an optional limit.
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { MAIN_AGENT_REF } from "@polvo/shared";
import {
  AgentAvatar,
  Badge,
  Button,
  Icon,
  Input,
  Popover,
  SegmentedControl,
  Select,
  Switch,
  Textarea,
  type SelectOption,
} from "@polvo/ui";
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  ApiError,
  useAgentChatChoices,
  useSpaceSettings,
  useThread,
  useThreads,
  type Agent,
  type Thread,
} from "../../../api";
import { Disclosure } from "../../../components/Disclosure";
import { agentSeed } from "../../../lib/agents";
import { insertToken, segments, toDisplay, toStored, tokenAt } from "./model/refs";
import {
  DEFAULT_SCHEDULE,
  EVERY_DAY,
  SHORT_NAMES,
  WEEKDAYS,
  WEEK_ORDER,
  fromGrammar,
  hourChoices,
  humanFromState,
  timeZoneName,
  toGrammar,
  type ScheduleState,
} from "./model/schedule";
import type { RefOption } from "./model/words";

/** Names for references both ways, unique within the automation. */
export interface RefNames {
  nameOf: (raw: string) => string | undefined;
  rawOf: (name: string) => string | undefined;
}

// ---------- text that can hold earlier results ----------

export interface RefTextProps {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  value: string;
  onChange: (stored: string) => void;
  multiline?: boolean;
  placeholder?: string;
  /** What can be inserted here (results of steps that lead in). */
  options: { main: RefOption[]; more: RefOption[] };
  names: RefNames;
}

/**
 * A field whose text may include results of earlier steps. They show as `⟨Mila's answer⟩` and
 * are stored as the real reference (`{{nodes.ask.output.text}}`); one Backspace removes a whole
 * one. "Insert" lists what earlier steps answer, in plain words.
 */
export function RefText({
  label,
  hint,
  error,
  value,
  onChange,
  multiline = false,
  placeholder,
  options,
  names,
}: RefTextProps) {
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const display = toDisplay(value, names.nameOf);
  const known = (name: string) => names.rawOf(name) !== undefined;
  const chips = [
    ...new Set(
      segments(display, known)
        .filter((s) => s.chip)
        .map((s) => s.text.slice(1, -1)),
    ),
  ];

  useLayoutEffect(() => {
    if (caret.current === null || !ref.current) return;
    ref.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  const commit = (text: string, at?: number) => {
    if (at !== undefined) caret.current = at;
    onChange(toStored(text, names.rawOf));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (e.key !== "Backspace" && e.key !== "Delete") return;
    const el = e.currentTarget;
    if (el.selectionStart === null || el.selectionStart !== el.selectionEnd) return;
    const hit = tokenAt(display, el.selectionStart, e.key === "Backspace" ? "before" : "after");
    if (!hit || !known(display.slice(hit.start + 1, hit.end - 1))) return;
    e.preventDefault();
    commit(display.slice(0, hit.start) + display.slice(hit.end), hit.start);
  };

  const insert = (o: RefOption) => {
    const el = ref.current;
    const name = names.nameOf(o.raw) ?? o.label;
    const start = el?.selectionStart ?? display.length;
    const end = el?.selectionEnd ?? display.length;
    const next = insertToken(display, start, end, name);
    commit(next.text, next.caret);
    el?.focus();
  };

  const common = {
    ref,
    label,
    hint,
    error,
    value: display,
    placeholder,
    onKeyDown,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) =>
      commit(e.target.value),
  };

  return (
    <div className="aed-ref">
      {multiline ? <Textarea {...common} autosize rows={3} /> : <Input {...common} />}
      <div className="aed-ref__bar">
        {chips.length > 0 ? (
          <span className="aed-ref__uses">
            <span className="aed-muted">Uses</span>
            {chips.map((c) => (
              <Badge key={c} variant="accent">
                {c}
              </Badge>
            ))}
          </span>
        ) : null}
        <InsertMenu label={label} options={options} names={names} onPick={insert} />
      </div>
    </div>
  );
}

function InsertMenu({
  label,
  options,
  names,
  onPick,
}: {
  label: string;
  options: { main: RefOption[]; more: RefOption[] };
  names: RefNames;
  onPick: (o: RefOption) => void;
}) {
  const groups = (list: RefOption[]) => {
    const out = new Map<string, RefOption[]>();
    for (const o of list) out.set(o.group, [...(out.get(o.group) ?? []), o]);
    return [...out];
  };
  const row = (o: RefOption, close: () => void) => (
    <li key={o.raw}>
      <Button
        variant="ghost"
        className="aed-insert__item"
        onClick={() => {
          onPick(o);
          close();
        }}
      >
        {names.nameOf(o.raw) ?? o.label}
      </Button>
    </li>
  );
  return (
    <Popover
      aria-label={`Insert into ${label}`}
      placement="bottom-end"
      className="aed-insert"
      trigger={({ ref, ...props }) => (
        <Button
          ref={ref}
          {...props}
          variant="ghost"
          size="sm"
          leadingIcon={<Icon icon={PlusIcon} />}
          aria-label={`Insert a result into ${label}`}
        >
          Insert
        </Button>
      )}
    >
      {({ close }) => (
        <div className="aed-insert__body polvo-scroll">
          <p className="aed-muted">Results of earlier steps. They fill in when it runs.</p>
          {groups(options.main).map(([group, list]) => (
            <section key={group} className="aed-insert__group">
              <h4>{group}</h4>
              <ul>{list.map((o) => row(o, close))}</ul>
            </section>
          ))}
          {options.more.length > 0 ? (
            <Disclosure summary="More results">
              {groups(options.more).map(([group, list]) => (
                <section key={group} className="aed-insert__group">
                  <h4>{group}</h4>
                  <ul>{list.map((o) => row(o, close))}</ul>
                </section>
              ))}
            </Disclosure>
          ) : null}
        </div>
      )}
    </Popover>
  );
}

// ---------- schedule ----------

const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);

/** "Every weekday at 8:00", built by picking; it writes the real schedule grammar. */
export function ScheduleField({
  value,
  onChange,
  error,
  timeZone,
}: {
  value: string;
  onChange: (at: string) => void;
  error?: ReactNode;
  /** The space's time zone, where the schedule runs (the catalog says). */
  timeZone?: string | undefined;
}) {
  const [state, setState] = useState<ScheduleState>(() => fromGrammar(value) ?? DEFAULT_SCHEDULE);
  const [seen, setSeen] = useState(value);
  const id = useId();

  // Follow changes from outside (undo, a draft) unless they are what we just wrote.
  if (seen !== value) {
    setSeen(value);
    const parsed = fromGrammar(value);
    if (parsed && toGrammar(state) !== value) setState(parsed);
  }

  const set = (next: ScheduleState) => {
    setState(next);
    onChange(toGrammar(next));
  };
  const toggleDay = (d: number) =>
    set({
      ...state,
      days: state.days.includes(d) ? state.days.filter((x) => x !== d) : [...state.days, d],
    });
  const minutes = MINUTES.includes(state.minute)
    ? MINUTES
    : [...MINUTES, state.minute].sort((a, b) => a - b);
  const same = (a: number[]) =>
    a.length === state.days.length && a.every((d) => state.days.includes(d));

  return (
    <fieldset className="aed-schedule" aria-describedby={`${id}-sum`}>
      <legend className="aed-label">When</legend>
      <SegmentedControl
        aria-label="How often"
        value={state.mode}
        onValueChange={(m) => set({ ...state, mode: m as ScheduleState["mode"] })}
        options={[
          { value: "days", label: "On certain days" },
          { value: "hours", label: "Every few hours" },
        ]}
      />
      {state.mode === "days" ? (
        <>
          <div className="aed-schedule__quick" role="group" aria-label="Quick picks">
            <Button
              size="sm"
              variant={same(WEEKDAYS) ? "secondary" : "ghost"}
              aria-pressed={same(WEEKDAYS)}
              onClick={() => set({ ...state, days: WEEKDAYS })}
            >
              Weekdays
            </Button>
            <Button
              size="sm"
              variant={same(EVERY_DAY) ? "secondary" : "ghost"}
              aria-pressed={same(EVERY_DAY)}
              onClick={() => set({ ...state, days: EVERY_DAY })}
            >
              Every day
            </Button>
            <Button
              size="sm"
              variant={same([0, 6]) ? "secondary" : "ghost"}
              aria-pressed={same([0, 6])}
              onClick={() => set({ ...state, days: [6, 0] })}
            >
              Weekends
            </Button>
          </div>
          <div className="aed-schedule__days" role="group" aria-label="Days">
            {WEEK_ORDER.map((d) => (
              <Button
                key={d}
                size="sm"
                variant={state.days.includes(d) ? "primary" : "secondary"}
                className="aed-day"
                aria-pressed={state.days.includes(d)}
                onClick={() => toggleDay(d)}
              >
                {SHORT_NAMES[d]}
              </Button>
            ))}
          </div>
          <div className="aed-schedule__time">
            <Select
              label="Hour"
              value={String(state.hour)}
              onChange={(v) => set({ ...state, hour: Number(v) })}
              options={Array.from({ length: 24 }, (_, h) => ({
                value: String(h),
                label: String(h).padStart(2, "0"),
              }))}
            />
            <Select
              label="Minute"
              value={String(state.minute)}
              onChange={(v) => set({ ...state, minute: Number(v) })}
              options={minutes.map((m) => ({
                value: String(m),
                label: String(m).padStart(2, "0"),
              }))}
            />
          </div>
        </>
      ) : (
        <Select
          label="Every"
          value={String(state.everyHours)}
          onChange={(v) => set({ ...state, everyHours: Number(v) })}
          options={hourChoices(state.everyHours).map((h) => ({
            value: String(h),
            label: h === 1 ? "hour" : `${h} hours`,
          }))}
          hint="Counted from midnight."
        />
      )}
      <p id={`${id}-sum`} className="aed-schedule__sum" aria-live="polite">
        <strong>{humanFromState(state)}</strong>
        <span className="aed-muted"> · {timeZoneName(timeZone)} time</span>
      </p>
      {state.mode === "days" && state.days.length === 0 ? (
        <p className="aed-error" role="alert">
          Pick at least one day.
        </p>
      ) : error ? (
        <p className="aed-error" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

// ---------- pickers ----------

export function AgentPicker({
  label,
  agents,
  value,
  onChange,
  error,
  hint,
}: {
  label: string;
  agents: Agent[];
  value: string;
  onChange: (id: string) => void;
  error?: ReactNode;
  hint?: ReactNode;
}) {
  const mainAgentId = useSpaceSettings().data?.mainAgentId ?? null;
  const main = agents.find((a) => a.id === mainAgentId);
  const options: SelectOption[] = useMemo(
    () => [
      // First: whoever is the main agent when the step runs, named as it is now.
      ...(main
        ? [
            {
              value: MAIN_AGENT_REF,
              label: `Main agent (${main.name})`,
              icon: <AgentAvatar seed={agentSeed(main)} name={main.name} size="xs" />,
            },
          ]
        : []),
      ...agents.map((a) => ({
        value: a.id,
        label: a.name,
        icon: <AgentAvatar seed={agentSeed(a)} name={a.name} size="xs" />,
      })),
    ],
    [agents, main],
  );
  const missing =
    value !== "" && !options.some((o) => o.value === value) && value !== MAIN_AGENT_REF;
  // The reference with no main agent in the space: nothing to show it as, and nothing it asks.
  const noMain = value === MAIN_AGENT_REF && !main;
  return (
    <Select
      label={label}
      value={missing || noMain ? "" : value}
      onChange={onChange}
      options={options}
      placeholder={agents.length ? "Pick an agent" : "No agents yet"}
      error={
        error ??
        (missing
          ? "That agent is gone. Pick another."
          : noMain
            ? "This space has no main agent. Make one in Agents, or pick an agent."
            : undefined)
      }
      hint={hint}
      disabled={agents.length === 0}
    />
  );
}

/** A chat a step may post in: an open chat of this agent, not a child chat. */
const isChatChoice = (t: Thread, agentId: string) =>
  t.kind === "agent" && t.agentId === agentId && !t.archived && !t.parentThreadId;

/** The agent a step's `agentId` names: the space's main agent now for `MAIN_AGENT_REF`. */
function useAskedAgentId(asked: string): string {
  const mainAgentId = useSpaceSettings().data?.mainAgentId ?? "";
  return asked === MAIN_AGENT_REF ? mainAgentId : asked;
}

/**
 * One of the agent's own chats (the main agent's, for a step that asks it by reference), for a
 * step that posts there: its open chats, without child chats or a routine's thread. The main chat leads, then the others, newest first. A chat picked earlier
 * that is older than the newest page is read by id: it is called gone only when that read finds
 * it missing, archived, a child chat or another agent's.
 */
export function ChatPicker({
  label,
  hint,
  agentId: asked,
  value,
  onChange,
  error,
}: {
  label: string;
  hint?: ReactNode;
  agentId: string;
  value: string;
  onChange: (id: string) => void;
  error?: ReactNode;
}) {
  // A step that asks the main agent posts in a chat of the main agent's now.
  const agentId = useAskedAgentId(asked);
  const chats = useAgentChatChoices(agentId);
  // The page holds the newest chats only. The main chat may be older: the chat list carries every
  // agent's main chat, so it is taken from there when the page lacks it.
  const sidebar = useThreads();
  const known = useMemo(() => {
    const open = (chats.data?.items ?? []).filter((t) => isChatChoice(t, agentId));
    const main = (sidebar.data ?? []).find(
      (t) => isChatChoice(t, agentId) && t.isDefault !== false,
    );
    return main && !open.some((t) => t.id === main.id) ? [main, ...open] : open;
  }, [chats.data, sidebar.data, agentId]);
  // A picked chat outside the page may still be there: only reading it by id says it is gone.
  const outside = chats.isSuccess && value !== "" && !known.some((t) => t.id === value);
  const picked = useThread(outside ? value : "");
  const pickedOpen = outside && picked.data && isChatChoice(picked.data, agentId);
  const options: SelectOption[] = useMemo(() => {
    const open = pickedOpen && picked.data ? [...known, picked.data] : known;
    const main = open.filter((t) => t.isDefault !== false);
    const others = open.filter((t) => t.isDefault === false);
    return [
      ...main.map((t) => ({ value: t.id, label: "Main chat" })),
      ...others.map((t) => ({ value: t.id, label: t.title || "Untitled chat" })),
    ];
  }, [known, pickedOpen, picked.data]);
  const gone =
    outside &&
    ((picked.isSuccess && !pickedOpen) ||
      (picked.error instanceof ApiError && picked.error.status === 404));
  // A step that asks the main agent, holding a live chat of another agent: the main agent when
  // it was picked. The run fails saying so (`PICKED_CHAT_OF_FORMER_MAIN`); so does the picker.
  const formerMain =
    asked === MAIN_AGENT_REF &&
    outside &&
    picked.data !== undefined &&
    picked.data.kind === "agent" &&
    !picked.data.archived &&
    !picked.data.parentThreadId &&
    picked.data.agentId !== null &&
    picked.data.agentId !== agentId;
  const failed = chats.isError || (outside && picked.isError && !gone);
  const loading = agentId !== "" && !failed && (chats.isPending || (outside && picked.isPending));
  return (
    <Select
      label={label}
      hint={hint}
      value={options.some((o) => o.value === value) ? value : ""}
      onChange={onChange}
      options={options}
      placeholder={
        agentId === ""
          ? "Pick an agent first"
          : loading
            ? "Loading chats…"
            : options.length || failed
              ? "Pick a chat"
              : "No chats with this agent yet"
      }
      error={
        error ??
        (formerMain
          ? "That chat belongs to your former main agent. Pick a chat of your main agent's."
          : gone
            ? "That chat is gone. Pick another."
            : failed
              ? "Could not load the chats. Try again."
              : undefined)
      }
      disabled={loading || options.length === 0}
    />
  );
}

export const NONE = "__none__";

/** A Select where "nothing picked" is a real choice (the agent's default workspace). */
export function OptionalPicker({
  label,
  value,
  onChange,
  options,
  noneLabel,
  hint,
  error,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (v: string | null) => void;
  options: SelectOption[];
  noneLabel: string;
  hint?: ReactNode;
  error?: ReactNode;
}) {
  return (
    <Select
      label={label}
      hint={hint}
      error={error}
      value={value ? value : NONE}
      onChange={(v) => onChange(v === NONE ? null : v)}
      options={[{ value: NONE, label: noneLabel }, ...options]}
    />
  );
}

// ---------- an optional limit behind a switch ----------

export interface LimitFieldProps {
  /** The switch's words, e.g. "Skip large pull requests". */
  label: string;
  hint?: ReactNode;
  /** The number's label, shown while the switch is on. */
  numberLabel: string;
  /** Filled in when the switch goes on. */
  suggested: number;
  min?: number;
  max?: number;
  /** Absent: off, no limit. */
  value: number | undefined;
  error?: ReactNode;
  onChange: (value: number | undefined) => void;
}

/**
 * An optional number behind a switch (`widget: "limit"`). Off stores nothing; on fills in the
 * suggested number and shows it. Emptying the number keeps the switch on and asks for one: until
 * then nothing is stored, so there is no limit.
 */
export function LimitField(p: LimitFieldProps) {
  const [emptied, setEmptied] = useState(false);
  const on = p.value !== undefined || emptied;
  return (
    <div className="aed-form">
      <Switch
        label={p.label}
        description={p.hint}
        checked={on}
        onCheckedChange={(next) => {
          setEmptied(false);
          p.onChange(next ? p.suggested : undefined);
        }}
      />
      {on ? (
        <Input
          label={p.numberLabel}
          error={p.error ?? (p.value === undefined ? "Enter a number, or switch this off." : undefined)}
          type="number"
          inputMode="numeric"
          min={p.min}
          max={p.max}
          value={p.value === undefined ? "" : String(p.value)}
          onChange={(e) => {
            const raw = e.target.value;
            setEmptied(raw === "");
            p.onChange(raw === "" ? undefined : Number(raw));
          }}
        />
      ) : null}
    </div>
  );
}

export interface LinesFieldProps {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  /** One entry per line. */
  value: string[];
  onChange: (lines: string[]) => void;
}

/** The non-empty, trimmed lines of the text: what a `widget: "lines"` field stores. */
export const linesOf = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/**
 * A list of text entries (`widget: "lines"`), one per line. The box keeps what is typed, so a new
 * empty line stays while writing; the stored list holds only the non-empty, trimmed lines.
 */
export function LinesField({ label, hint, error, value, onChange }: LinesFieldProps) {
  const [text, setText] = useState(() => value.join("\n"));
  // Something else changed the list (a reset, an undo): show it. Own edits parse back to `value`.
  const shown = linesOf(text);
  const same = shown.length === value.length && shown.every((l, i) => l === value[i]);
  if (!same) setText(value.join("\n"));
  return (
    <Textarea
      label={label}
      hint={hint}
      error={error}
      autosize
      rows={3}
      value={same ? text : value.join("\n")}
      onChange={(e) => {
        setText(e.target.value);
        onChange(linesOf(e.target.value));
      }}
    />
  );
}
