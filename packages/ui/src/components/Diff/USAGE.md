# Diff

One file's changes: its path and `+4 −3`, then its lines in a mono box. Added and removed lines carry
a sign and a tint (`--polvo-diff-add-bg`, `--polvo-diff-del-bg`). Lines never wrap: a long one
scrolls sideways inside the box, never the page. With no options it draws exactly what it always
did: no numbers, no colours; each option below is opt-in.

```tsx
import { Diff, DiffCounts, FilePath, languageForPath, highlightLines } from "@polvo/ui";

<Diff path="site/src/lib/date.ts" hunks={[lines]} />
<Diff path=".env.local" note="Contents not shown: a sensitive file" />

// a review: numbers, colours, a note under new line 12, the path drawn by the screen
<Diff
  path="site/src/lib/date.ts"
  hunks={[numberedLines]}
  showNumbers
  highlight
  notes={{ 12: <ReviewNote … /> }}
  hideHeader
/>

<DiffCounts added={4} removed={3} />
<FilePath path="site/src/lib/date.ts" />
```

| Prop | Type | Notes |
| --- | --- | --- |
| `path` | `string` | folder quiet, name in ink (`FilePath`) |
| `hunks` | `DiffLine[][]` | each `{ kind: "same" \| "added" \| "removed", text, oldNo?, newNo? }`; blocks are set apart by a rule |
| `note` | `string` | with no lines: why ("Contents not shown" by default) |
| `showNumbers` | `boolean` | draws `oldNo` and `newNo` in two columns before the sign (blank where a side has none) |
| `highlight` | `boolean` | colours the code in `language`, else the language `path`'s extension names, else plain |
| `language` | `DiffLang` | `"typescript"` (also TSX), `"javascript"` (JSX, MJS), `"sql"`, `"markdown"`, `"json"`, `"css"`, `"yaml"` |
| `notes` | `Record<number, ReactNode>` | by `newNo`: a full-width row right after that line (never a removed one), held at the left while the lines scroll |
| `hideHeader` | `boolean` | leaves out the path and counts |

## Colours

`highlight` runs `highlightLines` (lowlight, highlight.js grammars) on each side of a block as a
whole: removed lines with the old file's kept lines, the rest as the new file reads, so a comment
that opens on one line colours the next. Tokens are text nodes in `polvo-code--<kind>` spans
(`--polvo-code-*` colours, 5.2:1 on surface-2 and both tints), never markup. Fenced code in
`Markdown` uses the same table (`HLJS_KINDS`). A file over `HIGHLIGHT_MAX_CHARS` (16 000) in all
is plain text. `languageForPath(path)` and `highlightLines(lines, lang)` are exported for screens
that draw code their own way.

## Accessibility

The box is a focusable region named "Changes in <path>"; each added or removed line also says
"Added:" or "Removed:" to a screen reader, so colour is never the only signal. Line numbers are
hidden from screen readers; a note is read right after its line.
