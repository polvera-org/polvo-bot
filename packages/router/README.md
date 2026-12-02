# @polvo/router

First-prompt router, instruction-drafting help and the voice call's streaming fast model, over OpenRouter chat completions (architecture section 10, voice plan section 5). Pure functions plus one `fetch`-based client. Imports `@polvo/base`, `zod` and node builtins only. Reads no environment: the caller passes the key and model ids in.

## API

```ts
createRouter(o: {
  apiKey: string | null; fetch?: typeof fetch; baseUrl?: string;
  primary?: string;   // default cloudflare/clef-flash      (POLVO_ROUTER_MODEL)
  fallback?: string;  // default openai/gpt-6-luna-decisions (POLVO_ROUTER_FALLBACK)
  timeoutMs?: number; // per attempt, default 5000
  redact?: (text: string) => string; // engine's redactor, runs before the 4 000 char cap
}): { route(input: RouterInput, dflt: Candidate, manual?: ManualPick | null): Promise<RouterDecision> }

createAssist(o: { apiKey: string | null; fetch?; baseUrl?; primary?; fallback?; timeoutMs? /* default 30000 */; redact? }): {
  draftInstructions({ role, traits[], notes? }): Promise<AssistResult>;          // AGT-4
  reviseInstructions({ instructions, request }): Promise<AssistResult>;          // "tighten", "add a rule about X"
  draftSkill({ name, purpose, triggers?, notes? }): Promise<AssistResult>;       // SKL-3
}

routerConfigFromEnv(env: Record<string, string | undefined>): { apiKey, primary?, fallback? }

createStreamChat(o?: {
  fetch?; baseUrl?;
  timeoutMs?;           // the whole turn, every attempt included, default 30000
  firstTokenTimeoutMs?; // per attempt, until the first text or tool call, default 10000
  redact?;              // over every outgoing message text and tool argument
}): { stream(req: StreamChatRequest): AsyncGenerator<StreamEvent> }

StreamChatRequest: { apiKey: string | null; model; fallbackModel?; reasoning?: boolean /* default false */;
  messages: StreamMessage[]; tools?: { name, description, parameters }[]; signal? }
```

`RouterDecision`: `{ candidate, source: 'router' | 'fallback' | 'agent_default' | 'owner', reason (<=140), costMicrousd, modelUsed, latencyMs, skipped?: { code, detail }, attempts[] }`.
`AssistResult`: `{ ok: true, text, costMicrousd, modelUsed, latencyMs, attempts } | { ok: false, reason, detail, costMicrousd, latencyMs, attempts }`.

Nothing throws. `skipped` is present exactly when `source === 'agent_default'`; the engine turns it into notice `router_skipped`. Cost is integer micro-USD from `usage.cost` and sums every attempt, including ones whose answer was rejected.

## Wire format

`POST {baseUrl}/chat/completions`, temperature 0, `response_format: json_schema` (strict), `usage: { include: true }`. Router asks for `{ choice: <index>, reason }`; an index, so the model cannot invent a harness. Second line of defence: the first balanced JSON object in the reply is extracted. Only the zod-parsed `RouterInput` shape is sent (extra fields are stripped), prompt cut to 4 000 chars, agent name 120, description 500, candidate note 200.

## Failure table

| Situation | Network call | Result |
| --- | --- | --- |
| `manual` pick given (CHAT-7) | none | `source: 'owner'`, cost 0 |
| No key (null, empty, blank) | none | `agent_default`, `skipped.code: 'no_key'` |
| Malformed input / no candidates | none | `agent_default`, `invalid_input` / `no_candidates` |
| Primary ok, valid index | 1 | `router` |
| Primary timeout, HTTP error, network error, empty body, bad JSON, index out of range | 2nd call to fallback | `fallback` if valid |
| Both fail | 2 | `agent_default`, `all_failed`, accumulated cost |

Assist: no key gives `{ ok: false, reason: 'unavailable' }` with no call; bad input gives `invalid_input`; both models failing gives `timeout`, `error` or `invalid_output` (the last attempt's cause). Assist never overwrites text itself; the caller shows the result as a suggestion.

## Streaming (`createStreamChat`)

The fast model behind a voice call; the host's `FastModel` service (`@polvo/kernel`) wraps it with the
key and the budget. `POST {baseUrl}/chat/completions` with `stream: true`, `provider: { sort: "latency" }`,
`usage: { include: true }`, and, unless `reasoning` is true, `reasoning: { effort: "none" }`. A model that
answers 400 naming reasoning is asked again with `reasoning: { enabled: false }`, and the client remembers
which way each model accepted.

Events, in order: `text` (`delta`) as it arrives; `usage` (`model`, `inputTokens`, `outputTokens`,
`costMicrousd`) once per call that reported it; `tool_call` (`{ id, name, arguments }`, arguments as JSON text,
`"{}"` when empty) once each call is complete; then exactly one `done` (`model`, `text`, `toolCalls`,
`costMicrousd`, `usageKnown`, `attempts`) or `error` (`code`, `message`, `detail`, `costMicrousd`, `usageKnown`,
`attempts`). Nothing throws.

| Situation | Result |
| --- | --- |
| No key (null, empty, blank) | `error` `no_key`, no call |
| Primary fails before any text or tool call (HTTP error, network, empty answer, nothing within `firstTokenTimeoutMs`) | `fallbackModel` tried once |
| Fails after text was sent | `error` (`provider`, `network`); no retry, the words are already out |
| `timeoutMs` passed | `error` `timeout`, no retry |
| `signal` aborted, or the consumer stops reading | the request stops at once; `error` `aborted` when still read |

The key goes only in the Authorization header; it is replaced by `[redacted]` in every `detail`, which also
passes `redact` and is cut to 200 characters. Cost is integer micro-USD from `usage.cost`, summed over every
attempt. An aborted turn usually has no usage yet (`usageKnown: false`).
