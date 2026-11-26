# @polvo/router

First-prompt router and instruction-drafting help over OpenRouter chat completions (architecture section 10). Pure functions plus one `fetch`-based client. Imports `@polvo/base`, `zod` and node builtins only. Reads no environment: the caller passes the key and model ids in.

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
