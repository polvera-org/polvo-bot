/**
 * The slash commands. Each one is also a row of the composer's "more" menu, so nobody has to know
 * they exist: typing "/" is the fast path, tapping is the same path.
 *
 * They run in the app (see `ThreadScreen`): the text is never sent to the agent.
 */

export type CommandId =
  | "clear"
  | "compact"
  | "diff"
  | "commit"
  | "discard"
  | "pr"
  | "stop"
  | "model";

export interface Command {
  id: CommandId;
  /** What you type. */
  name: `/${string}`;
  /** What the menu calls it. */
  label: string;
  /** One line: what happens. */
  description: string;
  /** Text after the command means something ("/commit fixed the dates"). */
  takesNote?: boolean;
  /** Other names that run it ("/compress" for "/compact"). */
  aliases?: readonly `/${string}`[];
}

/**
 * `/new` is gone: another conversation is another chat ("New chat" in the header). Typed anyway,
 * it shows this and sends nothing.
 */
export const NEW_HINT = "Use New chat to start another conversation. /clear resets this one.";

/** The retired `/new`, typed alone. With words after it, it is an ordinary message. */
export const isRetiredNew = (text: string): boolean => /^\/new$/i.test(text.trim());

export const COMMANDS: readonly Command[] = [
  {
    id: "clear",
    name: "/clear",
    label: "Clear this chat",
    description: "Start fresh and hide the earlier messages.",
  },
  {
    id: "compact",
    name: "/compact",
    label: "Compact the conversation",
    description: "Sum up the conversation so far and carry on from the summary. Files stay.",
    aliases: ["/compress"],
  },
  {
    id: "diff",
    name: "/diff",
    label: "View changes",
    description: "See what the agent changed, file by file.",
  },
  {
    id: "commit",
    name: "/commit",
    label: "Keep changes",
    description: "Save the changes. Add a note after the command if you like.",
    takesNote: true,
  },
  {
    id: "discard",
    name: "/discard",
    label: "Discard changes",
    description: "Throw the changes away and go back to how it was.",
  },
  {
    id: "pr",
    name: "/pr",
    label: "Open a pull request",
    description: "Send the changes to GitHub for review. Asks you first.",
  },
  {
    id: "stop",
    name: "/stop",
    label: "Stop",
    description: "Stop what the agent is doing right now.",
  },
  {
    id: "model",
    name: "/model",
    label: "Thinks with…",
    description: "Choose the program and model this conversation uses.",
  },
];

/** What a command needs to know about the thread to say whether it can run. */
export interface CommandContext {
  /** A run is going. */
  running: boolean;
  /** The current conversation has changes nobody kept or discarded. */
  hasChanges: boolean;
  /** Changes were kept and can still go out as a pull request. */
  hasKept: boolean;
  /** The folder has somewhere to send a pull request. */
  canOpenPr: boolean;
  /** Something was said in the current conversation (there is something to start over from). */
  hasConversation: boolean;
  /** There are messages showing in this chat (there is something to hide). */
  hasHistory: boolean;
}

export interface CommandState {
  enabled: boolean;
  /** Why not, in a few words. Shown in place of the description. */
  why?: string;
}

const no = (why: string): CommandState => ({ enabled: false, why });
const YES: CommandState = { enabled: true };

export function commandState(id: CommandId, c: CommandContext): CommandState {
  switch (id) {
    case "clear":
      if (c.running) return no("Wait until the agent is done, or stop it first.");
      return c.hasHistory ? YES : no("Nothing to clear yet.");
    case "compact":
      if (c.running) return no("Wait until the agent is done, or stop it first.");
      return c.hasConversation ? YES : no("Nothing to compact yet.");
    case "diff":
      return c.hasChanges ? YES : no("No changes waiting.");
    case "commit":
    case "discard":
      if (!c.hasChanges) return no("No changes waiting.");
      return c.running ? no("Wait until the agent is done.") : YES;
    case "pr":
      if (!c.canOpenPr) return no("This folder has nowhere to send a pull request.");
      if (!c.hasChanges && !c.hasKept) return no("No changes to send.");
      return c.running ? no("Wait until the agent is done.") : YES;
    case "stop":
      return c.running ? YES : no("Nothing is running.");
    case "model":
      return YES;
  }
}

const namesOf = (c: Command): readonly string[] => [c.name, ...(c.aliases ?? [])];

/**
 * Commands to offer for what is in the box. Only while the text is a single word starting with
 * "/": the moment there is a space or a second line it is a message (or a command with a note).
 * Names starting with the typed letters come first; from two letters on, also commands whose
 * label has a word starting with them ("/pull" finds "Open a pull request").
 */
export function matchCommands(input: string): Command[] {
  if (!/^\/[a-z]*$/i.test(input)) return [];
  const q = input.slice(1).toLowerCase();
  if (q === "") return [...COMMANDS];
  const starts = COMMANDS.filter((c) =>
    namesOf(c).some((n) => n.slice(1).startsWith(q)),
  );
  if (q.length < 2) return starts;
  const byLabel = COMMANDS.filter(
    (c) =>
      !starts.includes(c) &&
      c.label
        .toLowerCase()
        .split(/\s+/)
        .some((word) => word.startsWith(q)),
  );
  return [...starts, ...byLabel];
}

/**
 * Is this text a command? "/clear", "/commit a note". A command that takes no note must be typed
 * alone: "/clear the cover idea" is a message.
 */
export function parseCommand(text: string): { command: Command; note: string } | null {
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const typed = `/${m[1]!.toLowerCase()}`;
  const command = COMMANDS.find((c) => namesOf(c).includes(typed));
  if (!command) return null;
  const note = (m[2] ?? "").trim();
  if (note !== "" && !command.takesNote) return null;
  return { command, note };
}
