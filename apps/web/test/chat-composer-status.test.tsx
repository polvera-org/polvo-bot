import { ToastProvider } from "@polvo/ui";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NEW_HINT } from "../src/routes/chat/commands";
import { Composer } from "../src/routes/chat/Composer";
import {
  composerPlaceholder,
  composerStatus,
  WRITING_OUT,
  type ComposerState,
} from "../src/routes/chat/composerStatus";
import { user } from "./chat-helpers";

const LOCKED = "Polvo is compacting the conversation. You can send again when it is done.";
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
    expect(composerPlaceholder({ ...quiet, locked: LOCKED })).toBe(LOCKED);
    expect(composerPlaceholder({ ...quiet, newHint: true })).toBe(NEW_HINT);
    expect(composerPlaceholder({ ...quiet, writingOut: true })).toBe(WRITING_OUT);
    expect(composerPlaceholder({ ...quiet, running: true })).toBe(WORKING);
  });

  it("says one thing at a time: locked, then /new, then writing out, then working", () => {
    expect(composerStatus(all)?.words).toBe(LOCKED);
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
  const locked = (reason: string | null) => (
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
    expect(input).toHaveAttribute("placeholder", LOCKED);
    // Read out for a screen reader, and nowhere else on the page.
    expect(screen.getByTestId("composer-status")).toHaveTextContent(LOCKED);
    expect(screen.queryByText(LOCKED, { ignore: ".chat-sr" })).toBeNull();
    expect(document.querySelector(".composer__hint")).toBeNull();

    // The box stays typeable. With words in it the placeholder is out of sight, so Send, which
    // is off, says why.
    await u.type(input, "Next thing{Enter}");
    expect(input).toHaveValue("Next thing");
    const button = screen.getByRole("button", { name: "Send" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", LOCKED);
    expect(send).not.toHaveBeenCalled();

    // Done: the box is for a message again, and what was typed is still there to send.
    view.rerender(locked(null));
    expect(input).toHaveAttribute("placeholder", "Message Polvo");
    expect(screen.getByTestId("composer-status")).toBeEmptyDOMElement();
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("title", LOCKED);
    expect(input).toHaveValue("Next thing");
  });
});
