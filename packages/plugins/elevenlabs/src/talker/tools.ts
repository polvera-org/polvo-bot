// What the talker may do, fixed in code rather than in the prompt (voice calls plan §5): speak, call
// the screen tools, hand work to the agent with `ask_agent`, stop that work with `stop_work`, end
// the call with `end_call`, and use the agent's own `read` tools (`read-tools.ts`, resolved per
// call). Nothing else is offered to
// the model, whatever ElevenLabs sends in the request's `tools`.
//
// The screen tools are the spike's (`voice/tools.json`, its client tools). They run in the page:
// the talker hands each call back to ElevenLabs as a Responses function call, ElevenLabs runs it as
// a client tool in the page and calls the route again with the output. So every ElevenLabs agent is
// sent them as client tools (`agentBody`). `ask_agent`, `stop_work` and `end_call` are the talker's
// own and never leave Polvo: ElevenLabs is not told of them. `end_call` ends the call through
// Polvo's own hang-up (the page hears `ending`), not ElevenLabs' end-call system tool.
import { isRecord } from "@polvo/base";
import type { FastModelTool } from "@polvo/kernel";

export const ASK_AGENT = "ask_agent";
export const STOP_WORK = "stop_work";
export const END_CALL = "end_call";
/**
 * ElevenLabs' system tool for staying quiet: a function call by this name makes the agent say
 * nothing until the owner speaks. Never offered to the fast model: the talker calls it itself, in
 * code, on a turn of silence (`silence.ts`).
 */
export const SKIP_TURN = "skip_turn";

const obj = (required: string[], properties: Record<string, unknown>) => ({
  type: "object",
  required,
  properties,
});

/** The screen tools, as the model and ElevenLabs are told about them. */
export const SCREEN_TOOLS: readonly FastModelTool[] = [
  {
    name: "show_page",
    description:
      "Put a written page on the owner's screen as a card: a summary, a plan, a draft, a comparison, or a brief. Use it when something is easier to read than to hear. Say one short sentence about it out loud and do not read the page aloud.",
    parameters: obj(["title", "markdown"], {
      title: { type: "string", description: "A short title for the card, two to five words." },
      markdown: {
        type: "string",
        description:
          "The page in Markdown. Headings, short paragraphs, lists, bold and links are supported. No tables or images.",
      },
    }),
  },
  {
    name: "show_sources",
    description:
      "Put a list of web links on the owner's screen as a card. Only use addresses the owner gave you or that a tool returned. Never invent an address.",
    parameters: obj(["title", "sources"], {
      title: { type: "string", description: "A short title for the card." },
      sources: {
        type: "array",
        description: "The links, most useful first. At most six.",
        items: obj(["title", "url"], {
          title: { type: "string", description: "The page's title." },
          url: { type: "string", description: "The full web address, starting with https://." },
          note: { type: "string", description: "One sentence on why this link matters." },
        }),
      },
    }),
  },
  {
    name: "close_card",
    description:
      "Close what is on the owner's screen when they ask, or when it is no longer needed.",
    parameters: obj(["which"], {
      which: {
        type: "string",
        enum: ["front", "all"],
        description: "front closes the card in front. all clears the screen.",
      },
    }),
  },
];

/** The hand-off tool. It returns at once; the result comes back later as a note. */
export const ASK_AGENT_TOOL: FastModelTool = {
  name: ASK_AGENT,
  description:
    "Hand real work to yourself on your full setup, where it runs in the background: research across sources, writing something long, code, anything that changes files or reaches outside. Returns at once; you are told when it is done.",
  parameters: obj(["title", "brief"], {
    title: { type: "string", description: "Two to five words naming the work." },
    brief: {
      type: "string",
      description: "What to produce, and anything the owner said that matters.",
    },
  }),
};

/** Stops work handed off with `ask_agent`, and whatever it passed on. It answers in a few words. */
export const STOP_WORK_TOOL: FastModelTool = {
  name: STOP_WORK,
  description:
    "Stop work you handed off with ask_agent that is still running, with any work it passed on to other agents. Use it when the owner says stop, cancel or never mind, or corrects what they asked. Tells you whether it stopped.",
  parameters: obj([], {
    work: {
      type: "string",
      description:
        "Which work: its id (w1, w2, ...) as you were told when it started, or its title. Leave it out when only one piece of work is running.",
    },
  }),
};

/**
 * Ends the call once the reply it is called in has been spoken. With work still running it ends
 * nothing until `stop_running_work` is true: the model is told to say that ending stops it.
 */
export const END_CALL_TOOL: FastModelTool = {
  name: END_CALL,
  description:
    "End the call, after a short goodbye in the same reply. Only when the owner clearly ends the conversation: they say goodbye, that's all, we're done, or ask you to hang up. Never on an ambiguous word like okay or thanks alone. The call ends once your reply has been spoken.",
  parameters: obj([], {
    stop_running_work: {
      type: "boolean",
      description:
        "Set to true only when work you handed off is still running and the owner agreed that ending the call stops it, or already said to stop it.",
    },
  }),
};

/** The tools every call is offered; the agent's read tools come after them. */
export const TALKER_TOOLS: readonly FastModelTool[] = [...SCREEN_TOOLS, ASK_AGENT_TOOL, STOP_WORK_TOOL, END_CALL_TOOL];

/** Names the talker's own tools take: never offered again as a read tool. */
export const TALKER_NAMES: ReadonlySet<string> = new Set(TALKER_TOOLS.map((t) => t.name));

const SCREEN_NAMES = new Set(SCREEN_TOOLS.map((t) => t.name));

/**
 * Who runs a tool call: the page (through ElevenLabs), the talker (`ask_agent`, `stop_work`,
 * `end_call`), the kernel (one of the call's read tools, `read`), or nobody. A name not offered on
 * this call is nobody's.
 */
export function routeOf(
  name: string,
  read: ReadonlySet<string> = new Set(),
): "screen" | "agent" | "stop" | "end" | "read" | "unknown" {
  if (name === ASK_AGENT) return "agent";
  if (name === STOP_WORK) return "stop";
  if (name === END_CALL) return "end";
  if (SCREEN_NAMES.has(name)) return "screen";
  return read.has(name) ? "read" : "unknown";
}

/** How long ElevenLabs waits for the page to answer a screen tool, as in the spike. */
export const SCREEN_TOOL_TIMEOUT_SECONDS = 5;

/** The screen tools as ElevenLabs client tools, for every ElevenLabs agent. */
export const screenClientTools = () =>
  SCREEN_TOOLS.map((t) => ({
    type: "client",
    name: t.name,
    description: t.description,
    expects_response: true,
    response_timeout_secs: SCREEN_TOOL_TIMEOUT_SECONDS,
    parameters: t.parameters,
  }));

/** The arguments the model wrote, as an object. Unreadable: empty. */
export function argsOf(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text || "{}");
    return isRecord(v) ? v : {};
  } catch {
    // ignore: the model wrote JSON that does not parse; it is treated as no arguments
    return {};
  }
}
