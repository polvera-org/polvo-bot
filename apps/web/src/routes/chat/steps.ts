import type { StepKind } from "@polvo/shared";

import { skillTitle } from "../../lib/skills";

/**
 * What an agent is doing, in the owner's words.
 *
 * A program reports its own tools by their internal names ("Bash polvo-site build", "Skill
 * build-a-page", "Write site/src/pages/Home.tsx"). The owner reads "Building the site", "Using its
 * skill: Build a page", "Writing Home.tsx". The exact name and what was asked for stay one tap
 * away, in the step's details.
 *
 * The server says what kind of work a call is (`kind`), whatever the program names its tools
 * ("Bash", "Terminal", "shell"). A run stored before kinds has none: its words come from the name,
 * exactly as they always did.
 */

interface RawStep {
  name: string;
  origin: "harness" | "app";
  summary: string;
  input?: unknown;
  /** The kind the server gave. Absent: a run stored before kinds, worded by the name. */
  kind?: StepKind;
}

/** Claude's tool names (cli and ACP), lowercased, by kind. */
const CLAUDE_KINDS: Readonly<Record<string, StepKind>> = {
  bash: "terminal",
  bashoutput: "terminal",
  killshell: "terminal",
  killbash: "terminal",
  edit: "edit",
  multiedit: "edit",
  write: "edit",
  notebookedit: "edit",
  read: "read",
  glob: "search",
  grep: "search",
  ls: "search",
  webfetch: "web",
  websearch: "web",
  skill: "skill",
};

/** Other harnesses' names, and ACP's own kinds, by kind. */
const OTHER_KINDS: Readonly<Record<string, StepKind>> = {
  shell: "terminal",
  execute: "terminal",
  terminal: "terminal",
  fetch: "web",
  search: "search",
};

/**
 * The kind of a call stored before the server said it, from its name: polvo's own tools are `app`,
 * then Claude's names, then a few others. Anything else is `other`.
 */
export function legacyKind(name: string, origin: "harness" | "app"): StepKind {
  if (origin === "app" || name.startsWith("mcp__")) return "app";
  const key = name.toLowerCase();
  return CLAUDE_KINDS[key] ?? OTHER_KINDS[key] ?? "other";
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** "Home.tsx" from "site/src/pages/Home.tsx". */
function fileName(path: string): string {
  const clean = path.replace(/[/\\]+$/, "");
  const at = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return at === -1 ? clean : clean.slice(at + 1);
}

/** "example.com" from an address; the address itself when it does not parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const clip = (s: string, max = 80): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** A sentence a program wrote about its own command: first line, no trailing full stop. */
const tidy = (s: string): string => {
  const line = clip((s.split("\n")[0] ?? "").trim().replace(/\.$/, ""));
  return line.charAt(0).toUpperCase() + line.slice(1);
};

/** Where an agent keeps what it remembers between conversations. */
const isNotes = (path: string): boolean =>
  /(^|[/\\])\.polvo[/\\]memory([/\\]|$)/.test(path) || /^memory\.md$/i.test(fileName(path));

/** A skill's own page, read from the agent's skills folder. */
function skillOfPath(path: string): string | null {
  const m = /[/\\]skills[/\\]([^/\\]+)[/\\]/.exec(path);
  return m?.[1] ?? null;
}

/** Commands an agent runs often, by what they are for. First match wins. */
const COMMANDS: readonly (readonly [RegExp, string])[] = [
  [/\bpolvo-site\s+build\b/, "Building the site"],
  [/\bpolvo-site\s+new\b/, "Starting the site"],
  [/\bpolvo-site\s+blocks\b/, "Looking at what a page can be built from"],
  [/\bpolvo-site\b/, "Working on the site"],
  [/\b(vitest|jest|pytest|(npm|pnpm|yarn|bun)\s+(run\s+)?test)\b/, "Running the tests"],
  [/\b(npm|pnpm|yarn|bun)\s+(run\s+)?build\b/, "Building it"],
  [/\b(npm|pnpm|yarn|bun)\s+(install|add|i)\b/, "Installing what it needs"],
  [/\bgit\s+(status|diff|log|show)\b/, "Checking what changed"],
  [/\bgit\s+commit\b/, "Saving its changes"],
  [/^\s*(ls|tree|find|fd)\b/, "Looking through the files"],
  [/^\s*(cat|head|tail|less|wc)\b/, "Reading a file"],
  [/^\s*(grep|rg|ag)\b/, "Searching the files"],
  [/^\s*(mkdir|cp|mv|touch)\b/, "Tidying the files"],
  [/^\s*(curl|wget)\b/, "Fetching something from the web"],
];

function commandWords(input: Record<string, unknown>): string {
  const command = text(input.command);
  for (const [pattern, words] of COMMANDS) if (pattern.test(command)) return words;
  // Programs often say what a command is for. That sentence beats the command itself.
  const described = text(input.description);
  return described ? tidy(described) : "Running a command";
}

/** What polvo's own tools are doing. Others carry a title from the server. */
const APP_TOOLS: Readonly<Record<string, string>> = {
  page_deploy: "Deploying the page",
  page_publish: "Asking to put the page live",
  page_list: "Looking at your pages",
};

/** "page_deploy" → "Page deploy": the last resort for a tool nobody described. */
const fromName = (name: string): string => {
  const words = name
    .replace(/^mcp__[^_]+__/, "")
    .replace(/[_-]+/g, " ")
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Working";
};

/**
 * True when the summary is the program's raw "<Tool> <argument>" line. A summary someone already
 * wrote in words ("Reading the brief") is left alone.
 */
const isRaw = (step: RawStep): boolean => {
  const s = step.summary.trim();
  return s === "" || s === step.name || s.startsWith(`${step.name} `);
};

const pathOf = (input: Record<string, unknown>): string =>
  text(input.file_path) || text(input.path) || text(input.notebook_path);

/** The skill a step uses: its input, else the argument on the program's raw line. */
function skillWords(step: RawStep, input: Record<string, unknown>): string {
  const said = isRaw(step) ? step.summary.slice(step.name.length).trim() : "";
  const skill = text(input.skill) || said;
  return skill ? `Using its skill: ${skillTitle(skill.replace(/^.*:/, ""))}` : "Using a skill";
}

function readWords(path: string): string {
  if (!path) return "Reading a file";
  if (isNotes(path)) return "Reading its notes";
  const skill = skillOfPath(path);
  if (skill) return `Reading its skill: ${skillTitle(skill)}`;
  return `Reading ${fileName(path)}`;
}

function writeWords(path: string): string {
  if (!path) return "Writing a file";
  return isNotes(path) ? "Writing in its notes" : `Writing ${fileName(path)}`;
}

const grepWords = (pattern: string): string =>
  pattern ? `Searching the files for “${clip(pattern, 40)}”` : "Searching the files";

const fetchWords = (url: string): string => (url ? `Reading ${hostOf(url)}` : "Reading a web page");

const webSearchWords = (query: string): string =>
  query ? `Searching the web for “${clip(query, 40)}”` : "Searching the web";

/** polvo's own tools and MCP tools: polvo's words, the tool's title, else its name. */
function appWords(step: RawStep): string {
  const known = APP_TOOLS[step.name.replace(/^mcp__[^_]+__/, "")];
  if (known) return known;
  return isRaw(step) ? fromName(step.name) : step.summary;
}

/**
 * The words of a step the server gave a kind. They come from what was asked for (the canonical
 * input keys `command`, `file_path`, `url`, `query`), never from the program's own title, which
 * over ACP is the raw command or path. The real command stays in the input, for the details.
 */
function kindWords(step: RawStep & { kind: StepKind }): string {
  const input = isRecord(step.input) ? step.input : {};
  switch (step.kind) {
    case "terminal":
      return commandWords(input);
    case "edit":
      return writeWords(pathOf(input));
    case "read":
      return readWords(pathOf(input));
    case "search": {
      const name = step.name.toLowerCase();
      if (name === "glob" || name === "ls") return "Looking through the files";
      const what = text(input.pattern) || text(input.query);
      return what ? grepWords(what) : "Looking through the files";
    }
    case "web": {
      const url = text(input.url);
      if (url) return fetchWords(url);
      const query = text(input.query);
      if (query || step.name.toLowerCase() === "websearch") return webSearchWords(query);
      return fetchWords("");
    }
    case "skill":
      return skillWords(step, input);
    case "app":
      return appWords(step);
    case "other":
      return nameWords(step);
  }
}

/** The one line a step shows: what the agent is doing, in plain words. */
export function stepWords(step: RawStep): string {
  const { kind } = step;
  return kind ? kindWords({ ...step, kind }) : nameWords(step);
}

/** A step's words from its tool's name: every run stored before kinds, and kind `other`. */
function nameWords(step: RawStep): string {
  const bare = step.name.replace(/^mcp__[^_]+__/, "");
  if (step.origin === "app" || bare !== step.name) return appWords(step);
  if (!isRaw(step)) return step.summary;

  const input = isRecord(step.input) ? step.input : {};
  const path = pathOf(input);
  switch (step.name.toLowerCase()) {
    case "skill":
      return skillWords(step, input);
    case "read":
      return readWords(path);
    case "write":
    case "edit":
    case "multiedit":
    case "notebookedit":
      return writeWords(path);
    case "glob":
    case "ls":
      return "Looking through the files";
    case "grep":
      return grepWords(text(input.pattern));
    case "bash":
    case "bashoutput":
    case "killshell":
      return commandWords(input);
    case "webfetch":
      return fetchWords(text(input.url));
    case "websearch":
      return webSearchWords(text(input.query));
    case "todowrite":
      return "Planning the steps";
    case "task":
    case "agent": {
      const described = text(input.description);
      return described ? tidy(described) : "Working on one part of it";
    }
    default: {
      const described = text(input.description);
      return described ? tidy(described) : fromName(step.name);
    }
  }
}
