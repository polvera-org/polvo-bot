// One model call of a turn, through the host's `FastModel` (voice calls plan §5): the request the
// plugin's settings make, and the stream read into what the turn needs. Text goes to `onText` the
// moment it arrives; tool calls come whole at the end. `FastModel` never throws, so neither does
// this: a failure is `error` with the service's code.
import type {
  FastModelErrorCode,
  FastModelMessage,
  FastModelService,
  FastModelTool,
  FastModelToolCall,
  SpaceRef,
} from "@polvo/kernel";

/** The fast model a call talks with (OpenRouter id), until the owner picks another. */
export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";

/** The fast model's settings, from the plugin's (`model`, `reasoning`, `fallbackModel`). */
export interface ModelSettings {
  model: string;
  reasoning: boolean;
  fallbackModel: string | null;
}

export function modelSettings(config: Readonly<Record<string, unknown>>): ModelSettings {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return {
    model: text(config.model) || DEFAULT_MODEL,
    reasoning: config.reasoning === true,
    fallbackModel: text(config.fallbackModel) || null,
  };
}

export interface RoundResult {
  text: string;
  toolCalls: FastModelToolCall[];
  inputTokens: number;
  outputTokens: number;
  /** Set when the call failed or was stopped. */
  error: { code: FastModelErrorCode; detail: string } | null;
}

export async function modelRound(o: {
  fastModel: FastModelService;
  space: SpaceRef;
  agentId: string;
  settings: ModelSettings;
  messages: FastModelMessage[];
  /** What the model is offered this round. */
  tools: readonly FastModelTool[];
  signal: AbortSignal;
  ref: string;
  onText: (delta: string) => void;
}): Promise<RoundResult> {
  const out: RoundResult = {
    text: "",
    toolCalls: [],
    inputTokens: 0,
    outputTokens: 0,
    error: null,
  };
  const events = o.fastModel.stream(o.space, {
    agentId: o.agentId,
    model: o.settings.model,
    ...(o.settings.fallbackModel ? { fallbackModel: o.settings.fallbackModel } : {}),
    reasoning: o.settings.reasoning,
    messages: o.messages,
    tools: [...o.tools],
    signal: o.signal,
    ref: o.ref,
  });
  for await (const e of events) {
    if (e.type === "text") {
      out.text += e.delta;
      o.onText(e.delta);
    } else if (e.type === "usage") {
      out.inputTokens += e.inputTokens;
      out.outputTokens += e.outputTokens;
    } else if (e.type === "done") {
      out.toolCalls = e.toolCalls;
    } else if (e.type === "error") {
      out.error = { code: e.code, detail: e.detail };
    }
  }
  return out;
}
