import { NEW_HINT } from "./commands";

/** What the message box knows about itself when it picks the sentence it shows. */
export interface ComposerState {
  agentName: string;
  /** A sent message is held under the box until a call is written up. */
  holding: boolean;
  /** Why nothing can be sent right now (a compaction), or null. */
  locked: string | null;
  /** The retired `/new` was just typed. */
  newHint: boolean;
  /** A recording is being written out. */
  writingOut: boolean;
  /** A run is going. */
  running: boolean;
}

/** One sentence of status for the message box. */
export interface ComposerStatus {
  words: string;
  /** Read out by a screen reader when it appears (a placeholder alone is not). */
  announced: boolean;
}

/** The placeholder's sentence while a recording is written out. */
export const WRITING_OUT = "Writing out what you said. You can keep typing.";

/** The placeholder's sentence while the agent works. */
export const workingWords = (agentName: string) =>
  `${agentName} is working. What you send now waits its turn.`;

/**
 * The one sentence of status the message box shows, or null when it has none.
 *
 * Every short status of the box goes through here and is shown one way: as the box's
 * placeholder, never as a line under it. A new one is a new line in this function. The first that
 * applies wins, so the box says one thing at a time: why sending is locked, then what replaced
 * `/new`, then a recording being written out, then the agent working. A held message has a line
 * of its own under the box (it shows the message's words), and the box adds nothing to it but a
 * recording being written out: the microphone is free again once the call is over, so the owner
 * can dictate while the message waits.
 */
export function composerStatus(state: ComposerState): ComposerStatus | null {
  if (state.holding) return state.writingOut ? { words: WRITING_OUT, announced: true } : null;
  if (state.locked) return { words: state.locked, announced: true };
  if (state.newHint) return { words: NEW_HINT, announced: true };
  if (state.writingOut) return { words: WRITING_OUT, announced: true };
  if (state.running) return { words: workingWords(state.agentName), announced: false };
  return null;
}

/** The message box's placeholder: its status when it has one, else whom the message is for. */
export function composerPlaceholder(state: ComposerState): string {
  return composerStatus(state)?.words ?? `Message ${state.agentName}`;
}
