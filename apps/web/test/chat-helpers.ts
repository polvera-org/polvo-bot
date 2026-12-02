import { configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect } from "vitest";

/**
 * Helpers for the chat screens' tests, written to stay quick on a busy machine:
 *
 * - `user()` types with no artificial pause between keys (user-event otherwise yields to a timer
 *   after every one).
 * - The message box is found inside the composer by test id. A role query over a whole thread
 *   computes an accessible name for every element in it, which is the slow part in jsdom.
 * - `say()` pastes its text in one go; only tests about typing type.
 *
 * The mock itself is unpaced in tests (`pace: 0`, no latency): a scripted run plays in one tick
 * and stops only where it waits for an approval, so nothing here waits on a clock.
 *
 * Waits return the moment their condition holds, so idle they cost nothing; the longer ceiling
 * only matters when the machine is so busy that a redraw takes most of a second.
 */
configure({ asyncUtilTimeout: 3000 });

export const user = () => userEvent.setup({ delay: null });
export type User = ReturnType<typeof user>;

export const composer = async () => within(await screen.findByTestId("composer"));

export async function box(): Promise<HTMLElement> {
  const el = (await composer()).getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(el).toBeEnabled());
  return el;
}

/*
 * Send and Stop are one button in the composer's last place: Stop while a run is going and the
 * box holds nothing, Send otherwise. `sendButton` throws and `stopButton` is null when the button
 * is the other one, so ask for Send with something in the box, and for Stop with it empty.
 */
export const sendButton = async () => (await composer()).getByRole("button", { name: "Send" });
export const stopButton = async () => (await composer()).queryByRole("button", { name: "Stop" });

/** No run is being streamed any more: the live turn folded into history. */
export const idle = () => waitFor(() => expect(screen.queryByTestId("live-turn")).toBeNull());

export const lastTurn = () => screen.getAllByTestId("turn").at(-1)!;

/** Say something (pasted, then Enter) and wait until it shows in the conversation. */
export async function say(u: User, text: string): Promise<void> {
  const input = await box();
  await u.click(input);
  await u.paste(text);
  await u.keyboard("{Enter}");
  await waitFor(() => expect(screen.getAllByTestId("message").at(-1)).toHaveTextContent(text));
}
