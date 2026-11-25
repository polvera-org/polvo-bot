// The one writer of a run's event log (architecture 5.4). `append` is the only way an event
// enters a run's transcript:
//
//   redact -> coalesce text deltas -> number -> store -> publish
//
// Redaction comes first, so nothing unredacted is ever numbered. Deltas of one message are merged
// for a few milliseconds before they get a seq, so what is stored is exactly what was shown and a
// replay needs no reconciliation. A batch is inserted before it is published (CHAT-9).
import { sleep } from "@polvo/base";
import { isTerminalRunState } from "@polvo/kernel";
import type { FinalReport, RunEvent, RunEventBody, RunEventOf } from "@polvo/kernel";

import { canonicalJson, eventData, eventFromParts } from "../core/canonical.js";
import { createStreamRedactor } from "../redact/index.js";
import type { SecretRedactor, StreamRedactor } from "../redact/index.js";

export interface StoredEvent {
  seq: number;
  type: string;
  data: Record<string, unknown>;
}

export interface RunLogOptions {
  runId: string;
  redactor: SecretRedactor;
  /** Inserts one batch. Must be idempotent per seq. */
  store(events: StoredEvent[]): Promise<void>;
  /** Called with a batch after it was stored. */
  publish(events: RunEvent[]): void;
  /** The last seq already stored (recovery continues a log). Default 0. */
  lastSeq?: number;
  coalesceMs?: number;
  /** Attempts per batch before `onStoreFailure`. Default 5. */
  storeAttempts?: number;
  /** Called once when a batch could not be stored. The run must end (architecture 5.4). */
  onStoreFailure?(err: unknown): void;
  now?: () => Date;
  /** Largest serialised tool input kept in an event. Default 16 KB. */
  maxInputBytes?: number;
}

const MAX_BACKOFF_MS = 5000;

export class RunLog {
  readonly runId: string;
  private seq: number;
  private closed = false;
  private failed = false;
  private readonly pending: RunEvent[] = [];
  private flushing: Promise<void> = Promise.resolve();
  private buffered: { messageId: string; text: string } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly streams = new Map<string, StreamRedactor>();
  private readonly openText = new Set<string>();
  private readonly openTools = new Map<string, string>();
  private output = false;
  private readonly coalesceMs: number;
  private readonly maxInputBytes: number;

  constructor(private readonly o: RunLogOptions) {
    this.runId = o.runId;
    this.seq = o.lastSeq ?? 0;
    this.coalesceMs = o.coalesceMs ?? 50;
    this.maxInputBytes = o.maxInputBytes ?? 16 * 1024;
  }

  get lastSeq(): number {
    return this.seq;
  }

  /** True once the terminal status was appended, or storing failed. Later appends are dropped. */
  get ended(): boolean {
    return this.closed || this.failed;
  }

  /**
   * True once a reply or a tool call was appended: the run said or did something, so running it
   * again could repeat it.
   */
  get hasOutput(): boolean {
    return this.output;
  }

  /** Tool calls that started and have not finished: id -> name. */
  get danglingTools(): ReadonlyMap<string, string> {
    return this.openTools;
  }

  /** For a log continued after a restart: tool calls the stored events left open. */
  adoptOpenTools(open: Iterable<[string, string]>): void {
    for (const [id, name] of open) this.openTools.set(id, name);
  }

  append(body: RunEventBody): void {
    if (this.ended) return;
    if (body.type === "text.delta" || body.type === "tool.started") this.output = true;
    if (body.type === "text.delta") return this.delta(body);
    if (body.type === "text.done") return this.closeText(body.messageId);
    this.emitBuffered();

    if (body.type === "tool.started") {
      if (this.openTools.has(body.toolCallId)) return;
      this.openTools.set(body.toolCallId, body.name);
      body = { ...body, input: this.boundedInput(body.input) };
    } else if (body.type === "tool.finished") {
      if (!this.openTools.delete(body.toolCallId)) return;
    } else if (body.type === "tool.progress") {
      if (!this.openTools.has(body.toolCallId)) return;
    }
    this.number(this.o.redactor.redactJson(body));
    if (body.type === "run.status" && isTerminalRunState(body.status)) this.closed = true;
  }

  /**
   * Ends the log: closes open text and dangling tool calls, then `report`, then the terminal
   * status, in that order, with nothing between the last two (architecture 5.2).
   */
  finish(report: FinalReport, status: RunEventOf<"run.status">): void {
    if (this.ended) return;
    for (const messageId of [...this.streams.keys()]) this.closeText(messageId);
    this.emitBuffered();
    for (const [toolCallId, name] of [...this.openTools]) {
      this.append({
        type: "tool.finished",
        toolCallId,
        name,
        ok: false,
        error: "The run ended before this call finished.",
      });
    }
    this.append({ type: "report", report });
    this.append(status);
  }

  /** Resolves when everything appended so far is stored and published. */
  flush(): Promise<void> {
    this.emitBuffered();
    return this.flushing;
  }

  // --- text ------------------------------------------------------------------------------------

  private delta(body: RunEventOf<"text.delta">): void {
    let stream = this.streams.get(body.messageId);
    if (!stream) {
      stream = createStreamRedactor(this.o.redactor);
      this.streams.set(body.messageId, stream);
    }
    this.bufferText(body.messageId, stream.push(body.text));
  }

  private closeText(messageId: string): void {
    const stream = this.streams.get(messageId);
    if (stream) {
      this.bufferText(messageId, stream.flush());
      this.streams.delete(messageId);
    }
    this.emitBuffered();
    if (this.openText.delete(messageId)) this.number({ type: "text.done", messageId });
  }

  private bufferText(messageId: string, text: string): void {
    if (text === "") return;
    if (this.buffered && this.buffered.messageId !== messageId) this.emitBuffered();
    if (this.buffered) {
      this.buffered.text += text;
      return;
    }
    this.buffered = { messageId, text };
    if (this.coalesceMs <= 0) return this.emitBuffered();
    this.timer = setTimeout(() => this.emitBuffered(), this.coalesceMs);
  }

  private emitBuffered(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const b = this.buffered;
    this.buffered = null;
    if (!b || this.ended) return;
    this.openText.add(b.messageId);
    // The stream redactor already masked the text; a second pass over the merged text catches a
    // secret that only exists once the pieces are joined.
    this.number({
      type: "text.delta",
      messageId: b.messageId,
      text: this.o.redactor.redact(b.text),
    });
  }

  // --- numbering and storage -------------------------------------------------------------------

  private boundedInput(input: unknown): unknown {
    if (input === undefined) return undefined;
    let size: number;
    try {
      size = JSON.stringify(input)?.length ?? 0;
    } catch {
      // ignore: unserializable input: the note says so
      return { note: "The input could not be serialised." };
    }
    return size > this.maxInputBytes
      ? { note: `The input was ${size} characters and is not shown.` }
      : input;
  }

  private number(body: RunEventBody): void {
    const at = (this.o.now?.() ?? new Date()).toISOString();
    this.seq += 1;
    const event = eventFromParts(this.runId, this.seq, body.type, eventData(at, body));
    this.pending.push(event);
    if (this.pending.length === 1) this.flushing = this.flushing.then(() => this.drain());
  }

  private async drain(): Promise<void> {
    while (this.pending.length > 0 && !this.failed) {
      const batch = this.pending.splice(0);
      const rows = batch.map((e) => {
        const { runId: _runId, seq, type, ...data } = e as RunEvent & Record<string, unknown>;
        return { seq, type, data: canonicalJson(data) as Record<string, unknown> };
      });
      const attempts = this.o.storeAttempts ?? 5;
      for (let attempt = 1; ; attempt++) {
        try {
          await this.o.store(rows);
          break;
        } catch (err) {
          if (attempt >= attempts) {
            this.failed = true;
            this.pending.length = 0;
            this.o.onStoreFailure?.(err);
            return;
          }
          await sleep(Math.min(MAX_BACKOFF_MS, 100 * 2 ** (attempt - 1)));
        }
      }
      this.o.publish(batch);
    }
  }
}
