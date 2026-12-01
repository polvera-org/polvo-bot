import { AGENT } from "./ids";

/**
 * What the profile screen knows about an agent that the agents table does not hold. Everything
 * else on a profile (skills, helpers, spend, recent work) is worked out from the other tables, so
 * the demo's team reads the same on every screen.
 */

/** Facts about a tool, in owner words. `label` is the short name, `does` finishes "Can …". */
export interface ToolFact {
  label: string;
  does: string;
  asksFirst: boolean;
}

export const TOOL_FACTS: Record<string, ToolFact> = {
  read_file: { label: "Read files", does: "read files", asksFirst: false },
  search: { label: "Search", does: "search through files", asksFirst: false },
  edit_file: { label: "Change files", does: "change files", asksFirst: false },
  write_file: { label: "Write files", does: "write new files", asksFirst: false },
  bash: { label: "Run commands", does: "run commands on this computer", asksFirst: true },
  run_commands: { label: "Run commands", does: "run commands on this computer", asksFirst: true },
  web_fetch: { label: "Read web pages", does: "read web pages", asksFirst: false },
  search_web: { label: "Search the web", does: "search the web", asksFirst: false },
  ask_web: { label: "Ask the web", does: "ask the web", asksFirst: false },
  send_email: { label: "Send email", does: "send email", asksFirst: true },
  post_slack: { label: "Post to Slack", does: "post in Slack", asksFirst: true },
  publish_page: { label: "Publish pages", does: "publish pages", asksFirst: true },
};

/** A tool the table does not know: still shown, in plain words, and asks first to be safe. */
export const unknownTool = (id: string): ToolFact => ({
  label: id.replace(/[_-]+/g, " "),
  does: `use ${id.replace(/[_-]+/g, " ")}`,
  asksFirst: true,
});

export interface ProfileExtra {
  /** Marketplace listing the agent came from (ids contain a slash). */
  entryId?: string;
  /** A newer marketplace version exists, with one line on what it changes. */
  updateNote?: string;
}

export const profileExtras = (): Record<string, ProfileExtra> => ({
  [AGENT.polResearch]: {
    entryId: "core/scout",
    updateNote: "Says how confident it is in each source, and why.",
  },
});

/** Agents that start paused in the demo, so the paused state is there to look at. */
export const startPaused = (): string[] => [AGENT.mavuRelease];
