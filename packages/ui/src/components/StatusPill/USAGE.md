# StatusPill

A state in words, one look everywhere a state is shown: chat, pages, automations, the team, agents.

```tsx
import { StatusPill } from "@polvo/ui";

<StatusPill tone="needs">Needs you</StatusPill>
<StatusPill tone="failed">Didn't work</StatusPill>
<StatusPill tone="working">Working</StatusPill>
```

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `tone` | `"needs" \| "failed" \| "working" \| "done" \| "quiet"` | - | |
| `size` | `"md" \| "xs"` | `"md"` | `xs`: 12px words and a 12px mark, for a dense row (a tool call's line) |
| `icon` | `ReactNode` | the tone's mark | `null` for words alone, e.g. under an avatar that already wears the state's glyph |
| `children` | `ReactNode` | - | the words, always |

- `needs` is the only fill: lime under ink with the `--polvo-control-border` rim. Your turn.
- `failed` is flame words with a cross, `working` sky words with moving dots, `done` ink with a check, `quiet` muted words.
- The default size is `--polvo-text-sm`; `size="xs"` is `--polvo-text-xs` with a slimmer pill.
- Use `Badge` for facts about a thing ("From the marketplace", "Live"), not for whose turn it is.
