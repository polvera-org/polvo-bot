/*
 * The engine every scripted scene on the page runs on, as plain data and pure functions: a loop
 * of steps, where it is, and what it has reached. Each scene keeps what is on screen at each
 * step next to its drawing (demo/view.ts, scenes/phone-view.ts, diagrams/org-view.ts), so the
 * story can be tested without a clock or a browser.
 *
 * A scene never rests on "thinking": every step has a length, and the last one is the result.
 */

export interface ScriptStep<Id extends string = string> {
  id: Id;
  seconds: number;
}

/** Where a loop is: which step, and how many times it has gone round. */
export interface ScriptAt {
  index: number;
  round: number;
}

export const SCRIPT_START: ScriptAt = { index: 0, round: 0 };

export function scriptNext(at: ScriptAt, length: number): ScriptAt {
  if (length <= 0) return SCRIPT_START;
  return at.index + 1 >= length
    ? { index: 0, round: at.round + 1 }
    : { index: at.index + 1, round: at.round };
}

/** How long one pass of the loop takes, in seconds. */
export function scriptSeconds(steps: readonly ScriptStep[]): number {
  return steps.reduce((sum, step) => sum + step.seconds, 0);
}

/** True once the loop has got to `target` (and until it starts over). */
export function reached<Id extends string>(
  steps: readonly ScriptStep<Id>[],
  current: Id,
  target: Id,
): boolean {
  const order = steps.map((step) => step.id);
  return order.indexOf(current) >= order.indexOf(target) && order.includes(target);
}

/** Which labelled beat a step belongs to: the last beat the loop has reached, or -1. */
export function beatAt<Id extends string>(
  steps: readonly ScriptStep<Id>[],
  beats: readonly { from: string }[],
  current: Id,
): number {
  let at = -1;
  beats.forEach((beat, i) => {
    if (reached(steps, current, beat.from as Id)) at = i;
  });
  return at;
}
