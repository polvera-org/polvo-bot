import { ToastProvider } from "@polvo/ui";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NEW_HINT } from "../src/routes/chat/commands";
import { Composer } from "../src/routes/chat/Composer";
import {
  COMPACTING_SHORT,
  compactingLock,
  composerPlaceholder,
  composerStatus,
  NEW_HINT_SHORT,
  WRITING_OUT,
  type ComposerLock,
  type ComposerState,
} from "../src/routes/chat/composerStatus";
import { user } from "./chat-helpers";

const REASON = "Polvo is compacting the conversation. You can send again when it is done.";
const LOCKED: ComposerLock = compactingLock("Polvo");
/**
 * About what a one-row box shows at phone width (360 px less "+", the microphone and Send)
 * before the placeholder's ellipsis cuts it.
 */
const PHONE_PLACEHOLDER = 30;
const WORKING = "Polvo is working. What you send now waits its turn.";

const quiet: ComposerState = {
  agentName: "Polvo",
  holding: false,
  locked: null,
  newHint: false,
  writingOut: false,
  running: false,
};
const all: ComposerState = {
  ...quiet,
  locked: LOCKED,
  newHint: true,
  writingOut: true,
  running: true,
};

describe("the message box's one sentence of status", () => {
  it("has none when nothing is going on: the placeholder says whom the message is for", () => {
    expect(composerStatus(quiet)).toBeNull();
    expect(composerPlaceholder(quiet)).toBe("Message Polvo");
  });

  it("says each status in the placeholder", () => {
    expect(composerPlaceholder({ ...quiet, locked: LOCKED })).toBe(COMPACTING_SHORT);
    expect(composerPlaceholder({ ...quiet, newHint: true })).toBe(NEW_HINT_SHORT);
    expect(composerPlaceholder({ ...quiet, writingOut: true })).toBe(WRITING_OUT);
    expect(composerPlaceholder({ ...quiet, running: true })).toBe(WORKING);
  });

  it("keeps the lock reason and the /new hint short enough to read whole on a phone", () => {
    expect(LOCKED).toEqual({ reason: REASON, short: "Compacting. Send when done." });
    expect(NEW_HINT_SHORT).toBe("New chat, or /clear to reset.");
    for (const state of [{ ...quiet, locked: LOCKED }, { ...quiet, newHint: true }]) {
      expect(composerPlaceholder(state).length).toBeLessThanOrEqual(PHONE_PLACEHOLDER);
    }
    // Whatever the agent is called: the short lock reason does not carry its name.
    expect(compactingLock("A Very Long Agent Name Indeed").short).toBe(COMPACTING_SHORT);
  });

  it("but a screen reader hears the whole sentence", () => {
    expect(composerStatus({ ...quiet, locked: LOCKED })).toEqual({
      words: REASON,
      placeholder: COMPACTING_SHORT,
      announced: true,
    });
    expect(composerStatus({ ...quiet, newHint: true })).toEqual({
      words: NEW_HINT,
      placeholder: NEW_HINT_SHORT,
      announced: true,
    });
  });

  it("says one thing at a time: locked, then /new, then writing out, then working", () => {
    expect(composerStatus(all)?.words).toBe(REASON);
    expect(composerStatus({ ...all, locked: null })?.words).toBe(NEW_HINT);
    expect(composerStatus({ ...all, locked: null, newHint: false })?.words).toBe(WRITING_OUT);
    expect(composerStatus({ ...all, locked: null, newHint: false, writingOut: false })?.words).toBe(
      WORKING,
    );
  });

  it("adds nothing to a held message, which has its own line under the box", () => {
    expect(composerStatus({ ...all, writingOut: false, holding: true })).toBeNull();
    expect(composerPlaceholder({ ...all, writingOut: false, holding: true })).toBe("Message Polvo");
  });

  it("but a recording written out while a message is held still says so, aloud", () => {
    expect(composerStatus({ ...all, holding: true })).toEqual({
      words: WRITING_OUT,
      placeholder: WRITING_OUT,
      announced: true,
    });
    expect(composerPlaceholder({ ...quiet, writingOut: true, holding: true })).toBe(WRITING_OUT);
  });

  it("is read out when it appears, except that the agent works, which never was", () => {
    expect(composerStatus({ ...quiet, locked: LOCKED })?.announced).toBe(true);
    expect(composerStatus({ ...quiet, newHint: true })?.announced).toBe(true);
    expect(composerStatus({ ...quiet, writingOut: true })?.announced).toBe(true);
    expect(composerStatus({ ...quiet, running: true })?.announced).toBe(false);
  });
});

describe("the message box while the conversation is compacted", () => {
  const send = vi.fn(() => Promise.resolve());
  const locked = (reason: ComposerLock | null) => (
    <ToastProvider>
      <Composer
        threadId="thread-composer-status"
        agentName="Polvo"
        running={false}
        locked={reason}
        commands={{
          running: false,
          hasChanges: false,
          hasKept: false,
          canOpenPr: false,
          hasConversation: true,
          hasHistory: true,
        }}
        onSend={send}
        onCommand={vi.fn()}
        onStop={vi.fn()}
        upload={() => Promise.reject(new Error("not in this test"))}
        onUploadError={vi.fn()}
        voice={{ status: null, transcribe: () => Promise.resolve(""), openSettings: vi.fn() }}
      />
    </ToastProvider>
  );

  it("says why in its placeholder, not in a line under it, and sends nothing until it is done", async () => {
    const u = user();
    const view = render(locked(LOCKED));
    const input = screen.getByRole("textbox", { name: "Message" });
    // Short in the placeholder, so a phone shows it whole.
    expect(input).toHaveAttribute("placeholder", COMPACTING_SHORT);
    // The whole sentence is read out for a screen reader, and stands nowhere else on the page.
    expect(screen.getByTestId("composer-status")).toHaveTextContent(REASON);
    expect(screen.queryByText(REASON, { ignore: ".chat-sr" })).toBeNull();
    expect(document.querySelector(".composer__hint")).toBeNull();

    // The box stays typeable. With words in it the placeholder is out of sight, so Send, which
    // is off, says why.
    await u.type(input, "Next thing{Enter}");
    expect(input).toHaveValue("Next thing");
    const button = screen.getByRole("button", { name: "Send" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", REASON);
    expect(send).not.toHaveBeenCalled();

    // Done: the box is for a message again, and what was typed is still there to send.
    view.rerender(locked(null));
    expect(input).toHaveAttribute("placeholder", "Message Polvo");
    expect(screen.getByTestId("composer-status")).toBeEmptyDOMElement();
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("title", REASON);
    expect(input).toHaveValue("Next thing");
  });
});
