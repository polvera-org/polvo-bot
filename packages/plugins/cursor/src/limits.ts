// What the app says Cursor runs cannot do (the plugins page, the health check's limits).
/** The sentence the app shows about what Cursor runs cannot do. */
export const CURSOR_LIMITS =
  "Cursor can't ask before it acts: it edits files only inside the agent's folders, runs only a short list of build commands, can't use polvo's tools, and starts each message as a fresh chat.";

/** The same in development (`POLVO_ISOLATION=none`), where Cursor has no shell sandbox. */
export const CURSOR_DEV_LIMITS =
  "On this computer Cursor runs as you with no sandbox around its commands: polvo can't stop an allowed command from reading or changing anything your account can, and Cursor can read files anywhere except a few credential folders. So it may not run node, npm, npx or pnpm here; polvo-site still runs and builds the page's own code. It can't ask before it acts, can't use polvo's tools, and starts each message as a fresh chat.";

const FRESH_CHAT = "starts each message as a fresh chat";
const NO_TOOLS = ", can't use polvo's tools";

/**
 * The limits sentence; with "Continue chats" in effect it no longer says every message is fresh,
 * and with "Polvo's tools" in effect it no longer says the tools are out of reach.
 */
export const cursorLimits = (development: boolean, resume = false, tools = false): string => {
  let limits = development ? CURSOR_DEV_LIMITS : CURSOR_LIMITS;
  if (resume) limits = limits.replace(FRESH_CHAT, "continues each chat (experimental)");
  if (tools) limits = limits.replace(NO_TOOLS, "");
  return limits;
};
