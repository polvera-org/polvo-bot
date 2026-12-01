import { NEW_HINT } from "./commands";

/**
 * Why nothing can be sent right now. `reason` is the full sentence, read out and on the Send
 * button; `short` is what the box's placeholder shows, short enough to fit at phone width.
 */
export interface ComposerLock {
  reason: string;
  short: string;
}

/** What the message box knows about itself when it picks the sentence it shows. */
export interface ComposerState {
  agentName: string;
  /** A sent message is held under the box until a call is written up. */
  holding: boolean;
  /** Why nothing can be sent right now (a compaction), or null. */
  locked: ComposerLock | null;
  /** The retired `/new` was just typed. */
  newHint: boolean;
  /** A recording is being written out. */
  writingOut: boolean;
  /** A run is going. */
  running: boolean;
}

/** One sentence of status for the message box. */
export interface ComposerStatus {
  /** The full sentence: what a screen reader hears. */
  words: string;
  /**
   * What the placeholder shows. A placeholder is one line cut with an ellipsis, so a status that
   * carries instructions has a version short enough to be read whole at phone width.
   */
  placeholder: string;
  /** Read out by a screen reader when it appears (a placeholder alone is not). */
  announced: boolean;
}

/** The placeholder's sentence while a recording is written out. */
export const WRITING_OUT = "Writing out what you said. You can keep typing.";

/** The placeholder's version of `NEW_HINT`, which a screen reader hears whole. */
export const NEW_HINT_SHORT = "New chat, or /clear to reset.";

/** The placeholder's version of why sending is locked while the conversation is compacted. */
export const COMPACTING_SHORT = "Compacting. Send when done.";

/** Why sending is locked while `agentName` compacts the conversation. */
export const compactingLock = (agentName: string): ComposerLock => ({
  reason: `${agentName} is compacting the conversation. You can send again when it is done.`,
  short: COMPACTING_SHORT,
});

/** The placeholder's sentence while the agent works. */
export const workingWords = (agentName: string) =>
  `${agentName} is working. What you send now waits its turn.`;

const said = (words: string, placeholder = words): ComposerStatus => ({
  words,
  placeholder,
  announced: true,
});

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
  if (state.holding) return state.writingOut ? said(WRITING_OUT) : null;
  if (state.locked) return said(state.locked.reason, state.locked.short);
  if (state.newHint) return said(NEW_HINT, NEW_HINT_SHORT);
  if (state.writingOut) return said(WRITING_OUT);
  if (state.running) {
    const words = workingWords(state.agentName);
    return { words, placeholder: words, announced: false };
  }
  return null;
}

/** The message box's placeholder: its status when it has one, else whom the message is for. */
export function composerPlaceholder(state: ComposerState): string {
  return composerStatus(state)?.placeholder ?? `Message ${state.agentName}`;
}
