# CodeBlock

A mono box under a small label: a command, a program's output, what went wrong. Long lines wrap
(breaking anywhere); the box scrolls up and down only, with the app's scrollbar.

```tsx
import { CodeBlock } from "@polvo/ui";

<CodeBlock label="Command" size="command" copyText={command}>{laidOut}</CodeBlock>
<CodeBlock label="Output" size="output" startAtEnd skipped="… earlier output not shown">{tail}</CodeBlock>
```

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `label` | `string` | - | the label over the box, and the box's accessible name |
| `copyText` | `string` | - | a Copy button that copies exactly this (it may differ from what is shown) |
| `startAtEnd` | `boolean` | `false` | opens scrolled to its end: an output's newest lines |
| `skipped` | `ReactNode` | - | a quiet first line in the box |
| `size` | `"default" \| "command" \| "output"` | `"default"` | grows to 12rem, 18rem or 16rem before it scrolls |

## Accessibility

The box takes focus (`tabIndex=0`) so a keyboard can scroll it, and shows the kit's focus ring. Copy
is named "Copy command" (the label's words) and says "Command copied" for two seconds after.
