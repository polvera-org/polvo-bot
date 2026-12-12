import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { SCRIPT_START, scriptNext, type ScriptAt, type ScriptStep } from "./script";

/** Observe the static homepage sections once, independently of their interactive demos. */
export function usePageReveals() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const main = ref.current;
    if (!main || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        target.setAttribute("data-seen", "true");
        observer.unobserve(target);
      }
    });
    // Observe individual examples so a tall stack on mobile doesn't enter all at once.
    const groups = main.querySelectorAll(
      ".creator-quote, .block .wrap > :not(.mocks), .mocks > figure, .budget .bar",
    );
    for (const group of groups) {
      group.setAttribute("data-seen", "false");
      observer.observe(group);
    }
    return () => observer.disconnect();
  }, []);
  return ref;
}

/**
 * True while any part of the element is on screen. Without an IntersectionObserver it is always
 * true. A scene uses it to play only while someone can see it.
 */
export function useInView<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) setInView(entry.isIntersecting);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, inView];
}

/**
 * Walks a script: each step is held for its own length, then the next one, round and round.
 * While `running` is false it stays where it is, and picks up from there.
 */
export function useScript(steps: readonly ScriptStep[], running: boolean, start = 0): ScriptAt {
  const [at, setAt] = useState<ScriptAt>({ ...SCRIPT_START, index: start });
  useEffect(() => {
    const step = steps[at.index];
    if (!running || !step) return;
    const timer = window.setTimeout(
      () => setAt((now) => scriptNext(now, steps.length)),
      step.seconds * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [running, at, steps]);
  return at;
}

/**
 * How many characters of `text` have been typed so far, while `on`. `run` names this pass of the
 * typing, so a new pass starts from nothing instead of flashing the last one.
 */
export function useTyped(text: string, on: boolean, seconds: number, run: number): number {
  const [typed, setTyped] = useState({ run: -1, count: 0 });
  useEffect(() => {
    if (!on) return;
    const start = Date.now();
    const total = Math.max(0.2, seconds) * 1000;
    const timer = window.setInterval(() => {
      const share = Math.min(1, (Date.now() - start) / total);
      setTyped({ run, count: Math.round(share * text.length) });
    }, 45);
    return () => window.clearInterval(timer);
  }, [on, text, seconds, run]);
  return on && typed.run === run ? typed.count : 0;
}

/**
 * The element's width in pixels, kept up to date. `fallback` is used until it has been measured,
 * and wherever there is no layout to measure (tests).
 */
export function useWidth<T extends Element>(fallback: number): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  /* measured before the first paint, so a narrow screen never shows the fallback's layout */
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const next = node.getBoundingClientRect().width;
      if (next > 0) setWidth(Math.round(next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * The element's outer size in pixels, kept up to date; null until it has been measured, and
 * wherever there is no layout to measure (tests). Meant for a box whose size is set from outside,
 * so what is drawn in it can be fitted to it without the fit changing the measure.
 */
export function useBox<T extends Element>(): [
  RefObject<T | null>,
  { width: number; height: number } | null,
] {
  const ref = useRef<T>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const next = { width: Math.round(rect.width), height: Math.floor(rect.height) };
      setBox((now) => (now?.width === next.width && now.height === next.height ? now : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, box];
}

const noChanges = () => () => undefined;

/**
 * False in a server render and in the browser's first render over it (hydration), true after.
 * What only the browser knows (the saved theme) shows only once this is true, so the page the
 * build rendered and the page the browser hydrates are the same.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noChanges,
    () => true,
    () => false,
  );
}
