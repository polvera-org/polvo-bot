import { DICTATION_BITS_PER_SECOND } from "@polvo/shared";

/**
 * The composer's microphone, without React: record with `MediaRecorder` until the owner stops or
 * cancels, then hand back one recording; and put the words heard into the box at the caret. The
 * upload, the toasts and the state of the button are the composer's.
 */

/** Where the Voice calls plugin's settings are: the toast that says it is needed links there. */
export const VOICE_PLUGIN_PATH = "/plugins/elevenlabs";

/** Why the composer's microphone waits while a voice call is going. */
export const MIC_ON_CALL =
  "Your call is using the microphone. Voice input works again once you hang up.";

/** What `MediaRecorder` is asked for, best first. The server takes all four. */
const RECORDING_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];

/** Why the microphone did not start. */
export type MicProblem = "denied" | "no_mic" | "unsupported" | "failed";

export const MIC_PROBLEMS: Record<MicProblem, string> = {
  denied:
    "The browser did not let Polvo use the microphone. Allow it in the site's settings, then try again.",
  no_mic: "No microphone was found. Connect one and try again.",
  unsupported: "This browser cannot record here. Voice input needs a recent browser.",
  failed: "The microphone could not start. Close other apps that use it and try again.",
};

export class MicError extends Error {
  constructor(readonly problem: MicProblem) {
    super(MIC_PROBLEMS[problem]);
    this.name = "MicError";
  }
}

/** `getUserMedia`'s refusal, by the DOMException name browsers give it. */
function problemOf(err: unknown): MicProblem {
  // A DOMException is not an Error everywhere; its name is what counts.
  const name = typeof err === "object" && err !== null && "name" in err ? String(err.name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError")
    return "denied";
  if (
    name === "NotFoundError" ||
    name === "OverconstrainedError" ||
    name === "DevicesNotFoundError"
  )
    return "no_mic";
  return "failed";
}

/** The first type this browser records, or undefined to let it choose. */
function recordingType(): string | undefined {
  if (typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
}

export interface Recording {
  /** Stops and gives the recording. The microphone is let go. */
  stop(): Promise<Blob>;
  /** Stops and throws the recording away. The microphone is let go. */
  cancel(): void;
}

/** Asks for the microphone and starts recording. Rejects with a {@link MicError}. */
export async function startRecording(): Promise<Recording> {
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia)
    throw new MicError("unsupported");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    throw new MicError(problemOf(err));
  }
  const release = () => stream.getTracks().forEach((t) => t.stop());
  const type = recordingType();
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      ...(type ? { mimeType: type } : {}),
      audioBitsPerSecond: DICTATION_BITS_PER_SECOND,
    });
    recorder.start();
  } catch {
    release();
    throw new MicError("failed");
  }
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const whole = () =>
    new Blob(chunks, { type: recorder.mimeType || type || chunks[0]?.type || "audio/webm" });
  return {
    stop: () =>
      new Promise<Blob>((resolve) => {
        if (recorder.state === "inactive") {
          release();
          resolve(whole());
          return;
        }
        recorder.onstop = () => {
          release();
          resolve(whole());
        };
        recorder.stop();
      }),
    cancel() {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
      release();
      chunks.length = 0;
    },
  };
}

/**
 * `words` put into `text` where the selection is (replacing it), with a space on each side where
 * the text there has none. The caret goes after the words and that space.
 */
export function insertWords(
  text: string,
  start: number,
  end: number,
  words: string,
): { text: string; caret: number } {
  const w = words.trim();
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before !== "" && !/\s$/.test(before) ? " " : "";
  const trail = after !== "" && !/^\s/.test(after) ? " " : "";
  const head = `${before}${lead}${w}${trail}`;
  return { text: `${head}${after}`, caret: head.length };
}

/** `m:ss` for the time recorded so far. */
export function elapsedLabel(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
