import { useSyncExternalStore } from "react";

/*
 * The Review page's short sounds, made with WebAudio (no audio file): a soft two-note rise when an
 * entry is decided, a tick on skip, and a four-note chime when the queue empties. The audio context
 * is only made or resumed inside a user gesture (`primeSound`, on the page's pointer, click and key
 * events), so a browser never blocks it and nothing plays before the owner touched the page. Muting
 * is remembered in this browser, and every tab open on it follows.
 */

export type Tone = "decided" | "skip" | "zero";

const KEY = "polvo.review.sound";

type AudioContextCtor = typeof AudioContext;

function contextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

let ctx: AudioContext | null = null;

function readOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

let on = readOn();
const listeners = new Set<() => void>();

/** Whether the sounds are on (they are unless the owner muted them). */
export const soundOn = () => on;

export function setSoundOn(next: boolean): void {
  on = next;
  try {
    localStorage.setItem(KEY, next ? "on" : "off");
  } catch {
    /* storage unavailable: muted for this visit only */
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Muted or unmuted in another tab: this one follows.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && e.key !== KEY) return;
    const next = readOn();
    if (next === on) return;
    on = next;
    listeners.forEach((l) => l());
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSoundOn(): boolean {
  return useSyncExternalStore(
    subscribe,
    soundOn,
    () => true,
  );
}

/**
 * Call from a user gesture (a click, a key): makes or resumes the audio context while the browser
 * allows it, so a sound after an answer from the server still plays.
 */
export function primeSound(): void {
  if (!on) return;
  try {
    const Ctor = contextCtor();
    if (!Ctor) return;
    ctx ??= new Ctor();
    if (ctx.state === "suspended") void ctx.resume();
  } catch {
    /* no audio here */
  }
}

/** Plays `tone`, when the sounds are on and the page was touched first (`primeSound`). */
export function playTone(tone: Tone): void {
  if (!on || !ctx || ctx.state !== "running") return;
  try {
    const c = ctx;
    const now = c.currentTime;
    const note = (freq: number, start: number, dur: number, gain: number, type: OscillatorType) => {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + start);
      g.gain.setValueAtTime(0.0001, now + start);
      g.gain.exponentialRampToValueAtTime(gain, now + start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(g);
      g.connect(c.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    };
    if (tone === "decided") {
      note(523.25, 0, 0.09, 0.055, "triangle");
      note(659.25, 0.055, 0.14, 0.055, "triangle");
    } else if (tone === "skip") {
      note(340, 0, 0.06, 0.03, "sine");
    } else {
      note(523.25, 0, 0.14, 0.06, "triangle");
      note(659.25, 0.08, 0.14, 0.06, "triangle");
      note(783.99, 0.16, 0.22, 0.06, "triangle");
      note(1046.5, 0.25, 0.34, 0.055, "sine");
    }
  } catch {
    /* no audio here */
  }
}
