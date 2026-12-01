# ToolRow

One tool call in a conversation, printed as a line of the page: the kind's icon, plain words, a
quiet fact on the right, a caret. A tap opens what it really did under it. `ToolRows` is the list
that holds calls made in a row.

```tsx
import { ToolRow, ToolRows } from "@polvo/ui";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";

<ToolRows>
  <ToolRow icon={TerminalWindowIcon} words="Running the tests" meta="18s">
    <CodeBlock label="Command" copyText={command}>{command}</CodeBlock>
  </ToolRow>
  <ToolRow icon={TerminalWindowIcon} words="Running the tests" state="running" meta="0:42" />
  <ToolRow icon={TerminalWindowIcon} words="Running the tests" state="failed" why="3 tests failed." />
</ToolRows>
```

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `icon` | `IconGlyph` | - | the kind of work; it never changes with the state |
| `words` | `ReactNode` | - | one line, cut while closed, whole and wrapped once open |
| `state` | `"running" \| "done" \| "failed" \| "needs"` | `"done"` | running: sky words, moving dots; failed: flame words, "Didn't work" pill; needs: ink words, lime "Needs your OK" pill |
| `meta` | `ReactNode` | - | mono facts on the right: a duration, `DiffCounts`. Not shown for failed and needs |
| `why` | `ReactNode` | - | failed: one line of what went wrong, shown without a tap |
| `open`, `onOpenChange` | `boolean`, `(open) => void` | own state | controlled when `open` is given |
| `children` | `ReactNode` | - | the details, drawn only while open. None: a still row |
| `group` | `boolean` | `false` | the details are a `ToolRows` of their own (a folded run), set in on a 2px rule |

## Accessibility

- The head is a real button (`Button`, ghost, sm) with `aria-expanded` and `aria-controls`; Enter and
  Space open and close it. Focus shows the kit's ring.
- The state is said in words: the pill for failed and needs, a screen-reader line for running and done.
- On a phone the line is 40px tall and the Button's hit area takes it to 44px; on a coarse pointer 44px.

## Theming hooks

Tokens: `--polvo-text-muted`, `--polvo-text-subtle`, `--polvo-surface-2` (open),
`--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-sky-text`, `--polvo-danger`,
`--polvo-lime-text`. Open is a fill and hover an overlay laid on it, so a hovered open row still
reads open; open also turns the words ink and the caret.
