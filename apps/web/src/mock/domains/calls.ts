import {
  callListQuery,
  callScreenSchema,
  callStartInput,
  isDictationType,
  MAX_DICTATION_BYTES,
  MAX_LIVE_CALLS,
  type CallCard,
  type CallDetailDto,
  type CallEvent,
  type CallLineDto,
  type CallList,
  type CallScreen,
  type CallStarted,
  type CallSummary,
  type CallTaskDto,
  type CallTaskState,
  type CallVoice,
  type CallVoices,
  type DictationUnavailable,
  type RunState,
  type VoiceAvailability,
} from "@polvo/shared";

import {
  CallVoiceError,
  type CallVoiceLink,
  type CallVoiceStart,
  type CallVoiceStarter,
} from "../../api/calls";
import type { RunEventSource } from "../../api/transport";
import { HttpError, notFound, parse, route, type MockContext } from "../http";
import { APPROVAL_TTL_MS, APPROVALS, type ApprovalRow } from "../player";
import { buildHelperScript } from "../scripts";
import {
  T,
  type AgentRow,
  type EdgeRow,
  type MessageRow,
  type PluginStateRow,
  type RunRow,
  type ThreadRow,
} from "../types";
import { isPaused } from "./agentProfile";
import { newSession, startRun, type Svc } from "./chat";
import { getInSpace, inSpace } from "./util";

/**
 * Stand-in for dictation (issue #64): no ElevenLabs, a fixed sentence after a short wait. The real
 * route needs the Voice calls plugin switched on with a key; `setDictationMock("off")` (or
 * `"no_api_key"`) plays a space without it. In a browser on the mock, the same switch is the
 * localStorage key `polvo.mock.dictation` (`off` or `no_api_key`; anything else is on), read on
 * every request.
 */
export const MOCK_TRANSCRIPT = "Can you check the dates on the second page?";

export type DictationMock = "on" | DictationUnavailable;

let state: DictationMock = "on";

export const setDictationMock = (s: DictationMock): void => {
  state = s;
};

const STORAGE_KEY = "polvo.mock.dictation";

function current(): DictationMock {
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    if (stored === "off" || stored === "no_api_key") return stored;
  } catch {
    // ignore: no storage, so the switch in memory decides
  }
  return state;
}

const REFUSALS: Record<DictationUnavailable, string> = {
  off: "Voice input needs the Voice calls plugin. Switch it on in its settings.",
  no_api_key:
    "Voice input needs an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
};

/**
 * Stand-in for `GET /api/calls/voices`: a dozen voices and a default from the Voice calls plugin's
 * `defaultVoice` setting in this space (none set: Rachel). Refused like dictation when the switch
 * above says the plugin is off or has no key. `setVoicesMock` (or the localStorage key
 * `polvo.mock.voices`: `empty`, `error`, `truncated`) plays the other states. The samples are short
 * tones made here, so the mock reaches no CDN.
 */
export type VoicesMock = "ok" | "empty" | "error" | "truncated";

let voicesState: VoicesMock = "ok";

export const setVoicesMock = (s: VoicesMock): void => {
  voicesState = s;
};

const VOICES_KEY = "polvo.mock.voices";

function voicesNow(): VoicesMock {
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(VOICES_KEY);
    if (stored === "empty" || stored === "error" || stored === "truncated") return stored;
  } catch {
    // ignore: no storage, so the switch in memory decides
  }
  return voicesState;
}

export const MOCK_DEFAULT_VOICE = "mock_voice_rachel";

/** Name, category and the pitch of its sample (Hz; 0: no sample). */
const VOICES: [string, string, number][] = [
  ["Rachel", "premade", 262],
  ["Adam", "premade", 294],
  ["Bella", "premade", 330],
  ["Domi", "premade", 349],
  ["Elli", "premade", 392],
  ["Josh", "premade", 440],
  ["Arnold", "premade", 0],
  ["Charlotte", "professional", 494],
  ["Matilda", "professional", 523],
  ["My voice", "cloned", 587],
  ["Narrator", "generated", 659],
  ["Studio Sam", "professional", 698],
  // ElevenLabs' library names run long: the picker must truncate it, never widen the page.
  [
    "Wren - warm, unhurried storyteller for long-form audiobooks and late-night radio",
    "generated",
    740,
  ],
];

/** A short tone as a WAV data URL: 8 kHz, 8-bit, mono, 0.6 s. */
function tone(hz: number): string {
  const rate = 8000;
  const n = Math.round(rate * 0.6);
  const bytes = new Uint8Array(44 + n);
  const v = new DataView(bytes.buffer);
  const text = (at: number, t: string) => {
    for (let i = 0; i < t.length; i++) v.setUint8(at + i, t.charCodeAt(i));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + n, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  text(36, "data");
  v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) {
    const fade = Math.min(1, i / 400, (n - i) / 400);
    bytes[44 + i] = 128 + Math.round(60 * fade * Math.sin((2 * Math.PI * hz * i) / rate));
  }
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(bin)}`;
}

const mockVoices = (): CallVoice[] =>
  VOICES.map(([name, category, hz]) => ({
    voiceId: `mock_voice_${name.toLowerCase().replace(/\W+/g, "_")}`,
    name,
    category,
    previewUrl: hz ? tone(hz) : null,
  }));

const VOICE_REFUSALS: Record<DictationUnavailable, string> = {
  off: "Voices come from the Voice calls plugin. Switch it on in its settings.",
  no_api_key: "Voices need an ElevenLabs API key. Add it in the Voice calls plugin's settings.",
};

export const routes = [
  route("GET", "/dictation", (ctx): VoiceAvailability => {
    ctx.space();
    const s = current();
    return s === "on"
      ? { available: true, calls: callsNow() !== "off" }
      : { available: false, reason: s, calls: false };
  }),

  route(
    "POST",
    "/calls",
    async (ctx): Promise<CallStarted> => {
      const spaceId = ctx.space();
      const input = parse(callStartInput, ctx.body);
      const mode = callsNow();
      if (current() !== "on" || mode === "off")
        throw new HttpError(
          "conflict",
          "Calls are off in this space. Switch on Calls on in the Voice calls plugin's settings.",
          { reason: "calls_off" },
        );
      const agent = getInSpace<AgentRow>(ctx, T.agents, input.agentId, "That agent");
      if (!agent.directChat)
        throw new HttpError(
          "conflict",
          `${agent.name} only takes work from other agents, so it cannot be called.`,
          { reason: "no_direct_chat" },
        );
      if (isPaused(ctx, agent.id))
        throw new HttpError(
          "conflict",
          `${agent.name} is paused. Resume it on its page, then call again.`,
          { reason: "paused" },
        );
      const going = [...live.values()].filter((c) => c.spaceId === spaceId && !c.ended).length;
      if (mode === "busy" || going >= MAX_LIVE_CALLS)
        throw new HttpError(
          "conflict",
          `This space already has ${MAX_LIVE_CALLS} calls going. Hang up one first.`,
          { reason: "too_many_calls" },
        );
      await new Promise<void>((done) => ctx.later(400, done));
      if (mode === "token_error")
        throw new HttpError(
          "upstream_error",
          "ElevenLabs could not start the call. Try again in a minute.",
        );
      const callId = ctx.uuid();
      const conversationId = `conv_mock_${callId.slice(0, 8)}`;
      live.set(callId, {
        callId,
        spaceId,
        conversationId,
        agentId: agent.id,
        threadId: input.threadId ?? null,
        startedAt: ctx.now(),
        lines: [],
        tasks: new Map(),
        svc: ctx,
        listeners: new Set(),
        ended: false,
        approvals: approvalsFor(ctx, spaceId),
      });
      return {
        callId,
        conversationId,
        token: "mock-conversation-token",
        agent: {
          id: agent.id,
          name: agent.name,
          avatarSeed: agent.avatarSeed,
          characterStyle: agent.characterStyle ?? null,
          characterLook: agent.characterLook ?? null,
        },
      };
    },
    201,
  ),

  route("POST", "/calls/:id/end", (ctx) => {
    ctx.space();
    endMockCall(ctx.params.id ?? "");
    return undefined;
  }),

  route("PUT", "/calls/:id/screen", (ctx) => {
    const spaceId = ctx.space();
    const screen = parse(callScreenSchema, ctx.body);
    const callId = ctx.params.id ?? "";
    const call = live.get(callId);
    if (!call || call.ended || call.spaceId !== spaceId) throw notFound("That call");
    lastScreen = { callId, screen };
    if (typeof window !== "undefined")
      (window as { __polvoMockCallScreen?: unknown }).__polvoMockCallScreen = lastScreen;
    return undefined;
  }),

  route("GET", "/calls", (ctx): CallList => {
    const spaceId = ctx.space();
    const q = parse(callListQuery, Object.fromEntries(ctx.query));
    const all = ctx.db
      .table<MockCallRow>(CALLS)
      .where((c) => c.spaceId === spaceId && (!q.agentId || c.agentId === q.agentId))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .filter((c) => !q.before || c.startedAt < q.before);
    const page = all.slice(0, q.limit);
    return {
      items: page.map(summaryOf),
      nextCursor: all.length > q.limit ? (page.at(-1)?.startedAt ?? null) : null,
    };
  }),

  route("GET", "/calls/:id", (ctx): CallDetailDto => {
    const row = getInSpace<MockCallRow>(ctx, CALLS, ctx.params.id ?? "", "That call");
    return { ...summaryOf(row), lines: row.lines, tasks: row.tasks };
  }),

  route("DELETE", "/calls/:id", (ctx) => {
    const id = ctx.params.id ?? "";
    const call = live.get(id);
    if (call && !call.ended)
      throw new HttpError("conflict", "This call is still going. Hang up first, then delete it.", {
        reason: "live",
      });
    const row = getInSpace<MockCallRow>(ctx, CALLS, id, "That call");
    for (const t of row.tasks) ctx.db.table(T.sessions).remove(t.sessionId);
    ctx.db.table<MockCallRow>(CALLS).remove(row.id);
    return undefined;
  }),

  route("POST", "/dictation", async (ctx) => {
    ctx.space();
    const s = current();
    if (s !== "on") throw new HttpError("conflict", REFUSALS[s], { reason: s });
    const audio = ctx.body;
    if (!(audio instanceof Blob) || !isDictationType(audio.type))
      throw new HttpError("validation_error", "Send the recording as WebM, Ogg or MP4 audio.");
    if (audio.size > MAX_DICTATION_BYTES)
      throw new HttpError(
        "validation_error",
        "That recording is larger than 10 MB. Record a shorter one.",
      );
    if (audio.size === 0)
      throw new HttpError("validation_error", "The recording is empty. Record again.");
    await new Promise<void>((done) => ctx.later(700, done));
    return { text: MOCK_TRANSCRIPT };
  }),

  route("GET", "/calls/voices", async (ctx): Promise<CallVoices> => {
    ctx.space();
    const s = current();
    if (s !== "on") throw new HttpError("conflict", VOICE_REFUSALS[s], { reason: s });
    await new Promise<void>((done) => ctx.later(300, done));
    const mode = voicesNow();
    if (mode === "error")
      throw new HttpError("upstream_error", "ElevenLabs could not list the voices. Try again.");
    const config = inSpace<PluginStateRow>(ctx, T.pluginStates).find(
      (p) => p.pluginId === "elevenlabs",
    )?.config;
    const set = typeof config?.defaultVoice === "string" ? config.defaultVoice.trim() : "";
    return {
      items: mode === "empty" ? [] : mockVoices(),
      truncated: mode === "truncated",
      defaultVoiceId: set || MOCK_DEFAULT_VOICE,
    };
  }),
];

/* ---- the call (voice calls plan §8) ----
 *
 * `POST /calls`, `POST /calls/:id/end` and the call's event stream, with a scripted voice in
 * place of ElevenLabs: no network and no microphone. The script connects, plays a short exchange
 * whose levels move the mouth, puts a page on screen, runs a task in the background, asks for the
 * owner's OK on an email while it runs (an approval card on screen), finishes the task, starts a
 * third piece of work and stops it when the owner says never mind (`stop_work`), then listens. Work
 * still running at the hang-up is stopped, as the server does. `setCallsMock` (or the localStorage key `polvo.mock.calls`) plays the other
 * states: `off` (calls switched off: no Call button, and a start is refused), `busy` (the space
 * has its calls going), `token_error` (ElevenLabs fails to start it), `mic_denied` (the browser
 * refuses the microphone), `drop` (the connection drops mid-call), `switch_off` (calls are
 * switched off mid-call), `end_self` (after the first exchange the owner says goodbye, and the agent
 * says one back and ends the call itself: `end_call`, the page hangs up once it was spoken). Tests
 * replace the voice with `setMockCallVoice`.
 */
export type CallsMock =
  "on" | "off" | "busy" | "token_error" | "mic_denied" | "drop" | "switch_off" | "end_self";

const CALL_MODES: readonly CallsMock[] = [
  "off",
  "busy",
  "token_error",
  "mic_denied",
  "drop",
  "switch_off",
  "end_self",
];
let callsState: CallsMock = "on";
/** The script's `switch_off` switched calls off for the rest of the page's life. */
let switchedOff = false;

export const setCallsMock = (s: CallsMock): void => {
  callsState = s;
};

const CALLS_KEY = "polvo.mock.calls";

function callsNow(): CallsMock {
  if (switchedOff) return "off";
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(CALLS_KEY);
    const found = CALL_MODES.find((m) => m === stored);
    if (found) return found;
  } catch {
    // ignore: no storage, so the switch in memory decides
  }
  return callsState;
}

interface MockLiveCall {
  callId: string;
  spaceId: string;
  conversationId: string;
  agentId: string;
  /** The chat it was placed from; the hang-up posts its card there (else the main chat). */
  threadId: string | null;
  startedAt: string;
  /** What was said, as the voice reported it (the server's talker writes these for real). */
  lines: { speaker: "owner" | "agent"; text: string; at: string }[];
  /** Work started in the call, by task id, as its events said. */
  tasks: Map<string, { title: string; state: CallTaskState }>;
  /** The services of the request that started it, for the hang-up's write-up. */
  svc: Svc;
  listeners: Set<(e: CallEvent) => void>;
  ended: boolean;
  approvals: MockCallApprovals;
}

/* ---- the hang-up's write-up and the Calls list (voice calls plan §7, §8) ----
 *
 * Hanging up a call where something was said keeps it for the Calls list (`GET /calls`,
 * `GET /calls/:id`, `DELETE /calls/:id`) and posts its card in the chat it was placed from (the
 * agent's main chat otherwise), as the server does: a child session per piece of work, a
 * transcript, and the `call` card with a summary (the server's is the voice model's; the mock's is
 * put together from the call). A call nobody spoke in leaves nothing. The owner's next message
 * in that chat marks the card carried (`carryMockCalls`), as the engine's next run does.
 */

/** A finished call, kept for the Calls list. */
export interface MockCallRow {
  id: string;
  spaceId: string;
  agentId: string;
  startedAt: string;
  endedAt: string;
  lines: CallLineDto[];
  tasks: CallTaskDto[];
}

/** The card a hang-up posted in a chat: drawn as a `call` item of that chat. */
export interface MockCallCardRow {
  id: string;
  spaceId: string;
  threadId: string;
  segmentIndex: number;
  at: string;
  agentId: string;
  text: string;
  card: CallCard;
}

const CALLS = T.calls;
const CALL_CARDS = "callCards";

function summaryOf(row: MockCallRow): CallSummary {
  const first = row.lines[0]?.text ?? "";
  return {
    id: row.id,
    agentId: row.agentId,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationMs: Date.parse(row.endedAt) - Date.parse(row.startedAt),
    live: false,
    firstWords: first.length > 120 ? `${first.slice(0, 119)}…` : first,
    taskCount: row.tasks.length,
  };
}

/** `[m:ss]` from the start of the call. */
const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `[${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}]`;
};

/** A piece of work's state as the write-up says it. */
const taskWords = (state: CallTaskState) =>
  state === "running" ? "still running" : state === "stopped" ? "stopped before it finished" : state;

/** The card's summary, put together from the call: what the owner asked, and the work handed off. */
function mockSummary(call: MockLiveCall, tasks: CallTaskDto[]): string {
  const asked = call.lines.find((l) => l.speaker === "owner")?.text.trim() ?? "";
  const work =
    tasks.length > 0
      ? `Work handed off: ${tasks.map((t) => `${t.title} (${taskWords(t.state)})`).join("; ")}.`
      : "No work was handed off.";
  return [asked ? `The owner asked: "${asked}"` : "The owner called.", work, "Nothing else is open."].join(" ");
}

/** The chat to post in: the one it was placed from, else the agent's main chat. */
function chatOf(svc: Svc, call: MockLiveCall): ThreadRow | undefined {
  const threads = svc.db.table<ThreadRow>(T.threads);
  const from = call.threadId ? threads.get(call.threadId) : undefined;
  if (from && from.agentId === call.agentId && from.archived !== true) return from;
  return threads.find(
    (t) => t.agentId === call.agentId && t.kind === "agent" && t.isDefault !== false,
  );
}

function writeUp(call: MockLiveCall): void {
  const { svc } = call;
  if (call.lines.length === 0) return;
  const agent = svc.db.table<AgentRow>(T.agents).get(call.agentId);
  if (!agent) return;
  const endedAt = svc.now();
  const start = Date.parse(call.startedAt);
  // The hang-up stopped what was still running (the server's `stopCallWork`).
  for (const t of call.tasks.values()) if (t.state === "running") t.state = "stopped";
  const tasks: CallTaskDto[] = [...call.tasks.values()].map((t) => {
    const session = newSession(svc, {
      agent,
      workspaceId: null,
      title: t.title,
      parentSessionId: call.callId,
    });
    if (t.state === "done")
      svc.db.table<MessageRow>(T.messages).insert({
        id: svc.uuid(),
        spaceId: call.spaceId,
        sessionId: session.id,
        author: "agent",
        status: "sent",
        runId: null,
        text: "Two invoices are overdue: 1042 (12 days) and 1057 (3 days).",
        attachments: [],
        createdAt: endedAt,
      });
    return { sessionId: session.id, title: t.title, state: t.state };
  });
  const lines: CallLineDto[] = call.lines.map((l) => ({
    id: svc.uuid(),
    speaker: l.speaker,
    at: l.at,
    text: l.text,
  }));
  svc.db.table<MockCallRow>(CALLS).insert({
    id: call.callId,
    spaceId: call.spaceId,
    agentId: call.agentId,
    startedAt: call.startedAt,
    endedAt,
    lines,
    tasks,
  });
  const chat = chatOf(svc, call);
  if (!chat) return;
  const durationMs = Date.parse(endedAt) - start;
  const text = [
    `Call transcript: Voice call with ${agent.name}.`,
    ...call.lines.map(
      (l) =>
        `${elapsed(Date.parse(l.at) - start)} ${l.speaker === "owner" ? "Owner" : agent.name}: ${l.text}`,
    ),
    ...(tasks.length > 0
      ? [
          "Work started in the call:",
          ...tasks.map(
            (t) => `- ${t.title}: ${taskWords(t.state)}.`,
          ),
        ]
      : []),
  ].join("\n");
  svc.db.table<MockCallCardRow>(CALL_CARDS).insert({
    id: svc.uuid(),
    spaceId: call.spaceId,
    threadId: chat.id,
    segmentIndex: chat.segmentIndex,
    at: endedAt,
    agentId: call.agentId,
    text,
    card: {
      kind: "call",
      callSessionId: call.callId,
      startedAt: call.startedAt,
      durationMs,
      tasks: tasks.map(({ title, state, sessionId }) => ({ title, state, sessionId })),
      carried: false,
      summary: mockSummary(call, tasks),
    },
  });
}

/** The `call` items of a chat (`threads.ts` puts them in its scroll). */
export function callItemsOf(
  svc: Pick<MockContext, "db">,
  threadId: string,
): (MockCallCardRow & { gone: boolean })[] {
  const calls = svc.db.table<MockCallRow>(CALLS);
  return svc.db
    .table<MockCallCardRow>(CALL_CARDS)
    .where((c) => c.threadId === threadId)
    .map((c) => ({ ...c, gone: !calls.get(c.card.callSessionId) }));
}

/** The owner's message in a chat: its call cards are carried to the agent's turn. */
export function carryMockCalls(svc: Pick<MockContext, "db">, threadId: string): void {
  const cards = svc.db.table<MockCallCardRow>(CALL_CARDS);
  const calls = svc.db.table<MockCallRow>(CALLS);
  for (const c of cards.where((x) => x.threadId === threadId && !x.card.carried))
    if (calls.get(c.card.callSessionId)) cards.update(c.id, { card: { ...c.card, carried: true } });
}

/**
 * The script's approval moment: work from the call asks for the owner's OK. A real approval row,
 * so the call screen reads it (`GET /approvals/:id`) and answers it (`POST /approvals/:id/decision`)
 * as on the real server. One still waiting when the call ends is cancelled, so it does not linger
 * in the space.
 */
interface MockCallApprovals {
  ask(): { id: string; title: string };
  settle(): void;
}

const MOCK_APPROVAL = {
  action: "Send an email",
  summary: "Send the overdue reminder for invoice 1042 to billing@example.com.",
  details: [
    { label: "To", value: "billing@example.com" },
    { label: "Subject", value: "Invoice 1042 is overdue" },
  ],
};

function approvalsFor(
  ctx: Pick<MockContext, "db" | "uuid" | "now">,
  spaceId: string,
): MockCallApprovals {
  const asked: string[] = [];
  const table = () => ctx.db.table<ApprovalRow>(APPROVALS);
  return {
    ask() {
      const now = ctx.now();
      const id = ctx.uuid();
      table().insert({
        id,
        spaceId,
        kind: "tool",
        status: "pending",
        ...MOCK_APPROVAL,
        runId: null,
        sessionId: null,
        threadId: null,
        requestedAt: now,
        expiresAt: new Date(Date.parse(now) + APPROVAL_TTL_MS).toISOString(),
        decidedAt: null,
      });
      asked.push(id);
      return { id, title: MOCK_APPROVAL.action };
    },
    settle() {
      for (const id of asked)
        if (table().get(id)?.status === "pending")
          table().update(id, { status: "cancelled", decidedAt: ctx.now() });
    },
  };
}

/** Live mock calls, by call id. */
const live = new Map<string, MockLiveCall>();

/**
 * The last screen report (`PUT /calls/:id/screen`), kept as the server keeps it: in memory only.
 * No UI shows it; in a browser on the mock it is `window.__polvoMockCallScreen` in the console.
 */
let lastScreen: { callId: string; screen: CallScreen } | null = null;

/** The last screen report a live mock call received, or null (for tests and a person debugging). */
export const lastMockCallScreen = (): { callId: string; screen: CallScreen } | null => lastScreen;

/** Sends an event on a live mock call's streams (the script; tests play the server with it). */
export function emitCall(callId: string, e: CallEvent): void {
  const call = live.get(callId);
  if (!call || call.ended) return;
  if (e.type === "task") call.tasks.set(e.id, { title: e.title, state: e.state });
  for (const l of call.listeners) l(e);
}

/** A line said on a live mock call (the voice reports it; the server's talker hears it for real). */
export function recordMockCallLine(callId: string, speaker: "owner" | "agent", text: string): void {
  const call = live.get(callId);
  if (!call || call.ended || !text.trim()) return;
  call.lines.push({ speaker, text, at: call.svc.now() });
}

/**
 * The script's approval moment, on demand (tests play the server with it): a real approval row
 * and the `approval` event for it. Answers its id, or null when the call is not live.
 */
export function askMockCallApproval(callId: string): string | null {
  const call = live.get(callId);
  if (!call || call.ended) return null;
  const asked = call.approvals.ask();
  emitCall(callId, { type: "approval", id: asked.id, title: asked.title, waiting: true });
  return asked.id;
}

/**
 * What the mock's delegate was asked: long and in paragraphs, as delegation messages usually are,
 * so the call screen's row has something to cut to one line and to scroll once opened.
 */
export const MOCK_DELEGATION_TASK = [
  "Go through every open invoice in the billing inbox and the shared Invoices folder, and list the ones that are past their due date.",
  "For each overdue invoice, give the number, the customer, the amount, the due date and how many days late it is. Sort them by days late, the oldest first. Leave out the ones already marked as disputed; list those separately at the end with the reason given in the thread.",
  "Check the payments received this week against the list before you call anything overdue: a payment that came in after the last sync can make an invoice look late when it is not. If a payment matches an invoice only in part, say how much is still open.",
  "Do not send anything to a customer. If a reminder seems due, draft it and say so; the owner sends reminders themselves.",
  "When you are done, write a short summary first (how many are overdue and the total open), then the full list.",
].join("\n\n");

/**
 * Work handed off from a mock call, as a run row the call screen follows over `/runs/:id/events`
 * the way it follows a real hand-off's run. Answers the run's id (the call task's id), or null when
 * the call is not live.
 */
export function startMockCallTask(callId: string, title: string): string | null {
  const call = live.get(callId);
  if (!call || call.ended) return null;
  const { svc } = call;
  const id = svc.uuid();
  svc.db.table<RunRow>(T.runs).insert({
    id,
    spaceId: call.spaceId,
    sessionId: call.callId,
    agentId: call.agentId,
    status: "queued",
    endReason: null,
    error: null,
    lastSeq: 0,
    costUsd: null,
    memory: null,
    startedAt: null,
    finishedAt: null,
    createdAt: svc.now(),
  });
  svc.player.emit(call.spaceId, id, { type: "run.status", status: "running" });
  emitCall(callId, { type: "task", id, state: "running", title });
  return id;
}

/**
 * The mock hand-off's run hands work to another agent of the space (`delegation.started` on its
 * run). The helper gets a session and a run of its own that plays a few steps (`buildHelperScript`;
 * `fails`: its run fails), as a real helper's would. Answers the delegation's id, or null when the
 * run, the call or another agent is missing.
 */
export function delegateInMockCallTask(
  callId: string,
  runId: string,
  task = MOCK_DELEGATION_TASK,
  agentId?: string,
  fails = false,
): string | null {
  const call = live.get(callId);
  if (!call || call.ended) return null;
  const { svc } = call;
  const agents = svc.db.table<AgentRow>(T.agents);
  // Whom the agent may hand work to on its team, else any other agent of the space.
  const to =
    agentId ??
    svc.db
      .table<EdgeRow>(T.edges)
      .find((e) => e.spaceId === call.spaceId && e.fromAgentId === call.agentId)?.toAgentId ??
    agents.find((a) => a.spaceId === call.spaceId && a.id !== call.agentId)?.id;
  const helper = to ? agents.get(to) : undefined;
  if (!helper) return null;
  const child = newSession(svc, {
    agent: helper,
    workspaceId: null,
    title: `${helper.name}: ${task.split("\n")[0]!.slice(0, 40)}`,
    pickedBy: "agent",
    parentSessionId: call.callId,
  });
  const started = startRun(svc, child, task, {
    author: "agent",
    steps: buildHelperScript({ seed: child.id, id: svc.uuid, prompt: task, fails }),
  });
  const delegationId = svc.uuid();
  const sent = svc.player.emit(call.spaceId, runId, {
    type: "delegation.started",
    delegationId,
    toAgentId: helper.id,
    childSessionId: child.id,
    childRunId: started.run.id,
    task,
  });
  return sent ? delegationId : null;
}

/**
 * The mock delegate finished (`delegation.finished` on the hand-off's run), by default with success
 * and the summary "Done.".
 */
export function finishMockDelegation(
  callId: string,
  runId: string,
  delegationId: string,
  state: RunState = "succeeded",
  summary = state === "succeeded" ? "Done." : "It did not work.",
): void {
  const call = live.get(callId);
  if (!call) return;
  call.svc.player.emit(call.spaceId, runId, {
    type: "delegation.finished",
    delegationId,
    state,
    summary,
    costMicrousd: 0,
  });
}

/** The mock hand-off's run takes a step of its own (a tool it uses), as its row's last action. */
export function stepInMockCallTask(callId: string, runId: string, summary: string): void {
  const call = live.get(callId);
  if (!call) return;
  call.svc.player.emit(call.spaceId, runId, {
    type: "tool.started",
    toolCallId: call.svc.uuid(),
    name: "search",
    origin: "app",
    summary,
  });
}

/** The mock hand-off finished: its run ends and the call hears the task is done. */
export function finishMockCallTask(callId: string, runId: string, title: string): void {
  const call = live.get(callId);
  if (!call) return;
  call.svc.player.emit(call.spaceId, runId, { type: "run.status", status: "succeeded" });
  emitCall(callId, { type: "task", id: runId, state: "done", title });
}

/**
 * The talker stopped a mock hand-off (`stop_work`): its run ends cancelled and the call hears the
 * task is stopped.
 */
export function stopMockCallTask(callId: string, runId: string, title: string): void {
  const call = live.get(callId);
  if (!call) return;
  call.svc.player.cancel(runId);
  emitCall(callId, { type: "task", id: runId, state: "stopped", title });
}

/** Ends a mock call: its streams hear `ended`. A second time does nothing. */
export function endMockCall(callId: string): void {
  const call = live.get(callId);
  if (!call || call.ended) return;
  emitCall(callId, { type: "ended" });
  call.ended = true;
  call.listeners.clear();
  call.approvals.settle();
  writeUp(call);
}

/**
 * `/calls/:id/events?space=<id>`: the call's events from now on. A call that is not live (or of
 * another space) fires `onerror`, like a 404 on a real EventSource.
 */
export class MockCallEvents implements RunEventSource {
  onerror: ((ev: Event) => void) | null = null;
  private readonly listeners = new Map<string, Set<(ev: MessageEvent<unknown>) => void>>();
  private closed = false;
  private unsubscribe: (() => void) | null = null;

  constructor(callId: string, space: string | null) {
    // Connect on the next tick, like a real EventSource (listeners are attached first).
    setTimeout(() => {
      if (this.closed) return;
      const call = live.get(callId);
      if (!call || call.ended || (space && call.spaceId !== space)) {
        this.onerror?.(new Event("error"));
        return;
      }
      const listener = (e: CallEvent) => this.dispatch(e);
      call.listeners.add(listener);
      this.unsubscribe = () => call.listeners.delete(listener);
    }, 0);
  }

  addEventListener(type: string, listener: (ev: MessageEvent<unknown>) => void): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  close(): void {
    this.closed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private dispatch(e: CallEvent): void {
    if (this.closed) return;
    const ev = new MessageEvent(e.type, { data: JSON.stringify(e) });
    for (const l of this.listeners.get(e.type) ?? []) l(ev);
  }
}

/** One step of the scripted call, `at` ms after it connected. */
interface Step {
  at: number;
  run: (c: ScriptedCall) => void;
}

interface ScriptedCall {
  start: CallVoiceStart;
  speaking: boolean;
  /** A short line the agent says: speaking now, listening after `ms`. */
  say(text: string, ms: number): void;
  /** The background work's run, and the delegations it hands on (one that fails), once started. */
  task: string | null;
  delegation: string | null;
  failing: string | null;
  /** A second piece of work, handed on to nobody: only the agent's own row shows for it. */
  lunch: string | null;
  /** A third piece of work, stopped when the owner says never mind. */
  newsletter: string | null;
}

const PAGE = [
  "# This week",
  "",
  "Three things, in order.",
  "",
  "1. **Send the quarterly report** by Wednesday.",
  "2. Review the two open pull requests.",
  "3. Book the team lunch for Friday.",
  "",
  "> The report is the one with a date on it.",
].join("\n");

const INVOICES = "Check open invoices";
const LUNCH = "Find a place for Friday's team lunch";
const NEWSLETTER = "Draft the team newsletter";
/** The invoices helper's summary: a first line long enough that its row cuts it to fit. */
const INVOICES_DONE = [
  "Two invoices are overdue, 1042 for 12 days and 1057 for 3 days, together 4,180.00 open; one more looked late but a payment that came in on Tuesday covers it in full.",
  "",
  "The full list is below.",
].join("\n");

const SCRIPT: Step[] = [
  { at: 900, run: (c) => c.start.events.onLine("owner", "Hi. What is on for this week?") },
  { at: 1000, run: (c) => emitCall(c.start.callId, { type: "thinking" }) },
  {
    at: 1700,
    run: (c) => {
      c.say("Three things. I have put them on your screen.", 2600);
      c.start.clientTools.show_page?.({ title: "This week", markdown: PAGE });
    },
  },
  {
    at: 5600,
    run: (c) => c.start.events.onLine("owner", "Can you check the open invoices while we talk?"),
  },
  { at: 5700, run: (c) => emitCall(c.start.callId, { type: "thinking" }) },
  {
    at: 6400,
    run: (c) => {
      c.say("Yes. I am looking at them in the background now.", 2400);
      c.task = startMockCallTask(c.start.callId, INVOICES);
    },
  },
  {
    // The work is handed on to other agents: their rows show on the call screen and stay, each
    // marked done or failed once it finishes.
    at: 7200,
    run: (c) => {
      if (!c.task) return;
      c.delegation = delegateInMockCallTask(c.start.callId, c.task);
      c.failing = delegateInMockCallTask(
        c.start.callId,
        c.task,
        "Look up the payment terms of each overdue customer.",
        undefined,
        true,
      );
    },
  },
  {
    at: 9000,
    run: (c) => {
      if (!askMockCallApproval(c.start.callId)) return;
      c.say("One thing needs your OK on screen: an email to billing.", 2400);
    },
  },
  {
    at: 10500,
    run: (c) => {
      if (c.task && c.failing) finishMockDelegation(c.start.callId, c.task, c.failing, "failed");
    },
  },
  {
    at: 12000,
    run: (c) => {
      if (c.task && c.delegation)
        finishMockDelegation(c.start.callId, c.task, c.delegation, "succeeded", INVOICES_DONE);
      if (c.task) finishMockCallTask(c.start.callId, c.task, INVOICES);
      emitCall(c.start.callId, { type: "thinking" });
    },
  },
  {
    at: 12800,
    run: (c) => {
      c.say("The invoices are checked. Two are overdue; the links are on your screen.", 3400);
      c.start.clientTools.show_sources?.({
        title: "Overdue invoices",
        sources: [
          {
            title: "Invoice 1042",
            url: "https://example.com/invoices/1042",
            note: "Due 12 days ago.",
          },
          {
            title: "Invoice 1057",
            url: "https://example.com/invoices/1057",
            note: "Due 3 days ago.",
          },
        ],
      });
    },
  },
  {
    at: 16800,
    run: (c) => c.start.events.onLine("owner", "And find somewhere for the team lunch on Friday."),
  },
  {
    // Work the agent does itself, handed on to nobody: its own row, with its last action.
    at: 17500,
    run: (c) => {
      c.say("I will look for a place now.", 1800);
      c.lunch = startMockCallTask(c.start.callId, LUNCH);
    },
  },
  {
    at: 18500,
    run: (c) => {
      if (c.lunch) stepInMockCallTask(c.start.callId, c.lunch, "Reading the team's calendar");
    },
  },
  {
    at: 20500,
    run: (c) => {
      if (c.lunch) stepInMockCallTask(c.start.callId, c.lunch, "Comparing three places near the office");
    },
  },
  {
    at: 23000,
    run: (c) => {
      if (c.lunch) finishMockCallTask(c.start.callId, c.lunch, LUNCH);
    },
  },
  {
    at: 25000,
    run: (c) => c.start.events.onLine("owner", "Also draft this week's team newsletter."),
  },
  {
    at: 25700,
    run: (c) => {
      c.say("I will start on it.", 1600);
      c.newsletter = startMockCallTask(c.start.callId, NEWSLETTER);
    },
  },
  {
    at: 28000,
    run: (c) => c.start.events.onLine("owner", "Actually, never mind the newsletter."),
  },
  {
    // The talker stops it (`stop_work`): its row shows it stopped, and nothing more is said of it.
    at: 28700,
    run: (c) => {
      if (c.newsletter) stopMockCallTask(c.start.callId, c.newsletter, NEWSLETTER);
      c.say("Stopped it.", 1200);
    },
  },
];

/**
 * `end_self`: the script's first exchange, then the owner says goodbye and the agent ends the call
 * itself (`end_call` on the server: the `ending` event once its goodbye was sent to the voice).
 */
const END_SELF_SCRIPT: Step[] = [
  ...SCRIPT.slice(0, 3),
  { at: 5600, run: (c) => c.start.events.onLine("owner", "That's all for now, thanks. Bye.") },
  { at: 5700, run: (c) => emitCall(c.start.callId, { type: "thinking" }) },
  {
    at: 6300,
    run: (c) => {
      c.say("Bye for now.", 1500);
      emitCall(c.start.callId, { type: "ending" });
    },
  },
];

/** What the mock's call voice is: the script, unless a test put its own in. */
let voiceOverride: CallVoiceStarter | null = null;

/** Replace the scripted voice (tests); null puts the script back. */
export const setMockCallVoice = (starter: CallVoiceStarter | null): void => {
  voiceOverride = starter;
};

/** The scripted call: what `mockCallVoice` in the transport switch hands the call screen. */
export const startMockCallVoice: CallVoiceStarter = (given) => {
  // Every line the voice reports is kept for the hang-up's write-up, whoever plays the voice.
  const start: CallVoiceStart = {
    ...given,
    events: {
      ...given.events,
      onLine(role, text) {
        recordMockCallLine(given.callId, role, text);
        given.events.onLine(role, text);
      },
    },
  };
  if (voiceOverride) return voiceOverride(start);
  const mode = callsNow();
  if (mode === "mic_denied")
    return Promise.reject(new CallVoiceError("mic_denied", "The browser refused the microphone."));
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };
  let over = false;
  const call: ScriptedCall = {
    start,
    speaking: false,
    task: null,
    delegation: null,
    failing: null,
    lunch: null,
    newsletter: null,
    say(text, ms) {
      call.speaking = true;
      start.events.onMode("speaking");
      start.events.onLine("agent", text);
      later(ms, () => {
        call.speaking = false;
        start.events.onMode("listening");
      });
    },
  };
  const link: CallVoiceLink = {
    setMuted: () => undefined,
    // No audio on the mock: the screen's voice switch has nothing to turn down.
    setVolume: () => undefined,
    // A voice-like loudness: syllables at about 5 a second, with a slower swell.
    level: () => {
      if (!call.speaking) return 0;
      const t = performance.now() / 1000;
      return Math.max(0, 0.55 * Math.abs(Math.sin(t * 15)) + 0.25 * Math.sin(t * 2.3));
    },
    nudge: () => undefined,
    end() {
      over = true;
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
  };
  return new Promise<CallVoiceLink>((resolve) => {
    later(600, () => {
      if (over) return;
      start.events.onConnect(start.conversationId);
      start.events.onMode("listening");
      for (const step of mode === "end_self" ? END_SELF_SCRIPT : SCRIPT) later(step.at, () => step.run(call));
      if (mode === "drop")
        later(7000, () => start.events.onDisconnect("error", "The connection dropped."));
      if (mode === "switch_off")
        later(7000, () => {
          switchedOff = true;
          endMockCall(start.callId);
        });
      resolve(link);
    });
  });
};

/**
 * Forget every mock call (a new or reset mock server). The switches (`setCallsMock`,
 * `setMockCallVoice`) stay: a test sets them before it mounts the app.
 */
export function resetMockCalls(): void {
  // Quietly: a mock server going away is not the call ending, and a page still following it
  // would ask the next server about it.
  for (const call of live.values()) {
    call.ended = true;
    call.listeners.clear();
  }
  live.clear();
  lastScreen = null;
  switchedOff = false;
}
