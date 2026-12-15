# Markdown

Safe GFM renderer for model, user and site text (`react-markdown` + plugins). Builds React elements only. Streaming-safe: re-render with a growing string; half-written tables and fences degrade to text/code and settle once complete.

## Import

```tsx
import { Markdown } from "@polvo/ui";

<Markdown compact>{message.text}</Markdown>;
```

Styles come from `import "@polvo/ui/styles.css"` once per app. Colors come from `--polvo-*` tokens, including `--polvo-syntax-*` for code, so a CSS override file can restyle everything.

## Props

| Prop         | Type          | Default  | Notes                                                                                                                                                                                                   |
| ------------ | ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `children`   | `string`      | required | markdown source                                                                                                                                                                                         |
| `className`  | `string`      | -        | merged onto the root `.polvo-md`                                                                                                                                                                        |
| `compact`    | `boolean`     | `false`  | tighter vertical rhythm (chat, small panels)                                                                                                                                                            |
| `topHeading` | `1 \| 2 \| 3` | `1`      | the level a `#` renders at. A screen has one `h1` (its title): pass `2` for a document shown as the body of a screen, `3` inside a titled section, card or sheet. Sizes stay those of the written level |

## Safety

- No raw HTML (no `rehype-raw`): `<script>`, `<img onerror>` etc. never become elements.
- Links: only `http(s):`, `mailto:` and in-page `#` (footnotes). Anything else (`javascript:`, `data:`, relative) renders as plain text. External links open in a new tab with `rel="noopener noreferrer nofollow"`.
- Images never render as `<img>`: the alt text is shown, linked when the URL is http(s). Output cannot load remote resources.
- Mermaid runs at `securityLevel: "strict"` with `htmlLabels: false`; KaTeX with `trust: false`.

## What the model can use

| Feature       | Syntax                                                | Notes                                                                                                                                                          |
| ------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tables        | `\| a \| b \|` + `\|---\|---\|`                       | the shared `<Table layout="scroll">`: scrolls sideways when wide, stays a table on a phone; numeric cells right-aligned (`R$ 1.250,50`, `-12%`); a header row with only empty cells is hidden |
| Task lists    | `- [x] done` / `- [ ] todo`                           | read-only checkboxes                                                                                                                                           |
| Strikethrough | `~~text~~`                                            |                                                                                                                                                                |
| Footnotes     | `text[^1]` + `[^1]: source`                           | rendered as a small list under a rule, with back-links                                                                                                         |
| Code          | fenced, with a language: ` ```ts `                    | highlighted (highlight.js "common" languages), language label, Copy button. Unlabeled fences are not highlighted                                               |
| Alerts        | `> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION` | tinted callout with icon; body is the rest of the quote                                                                                                        |
| Math          | `$$ ... $$` (inline or block), `$x^2$` inline         | KaTeX, lazy-loaded. A single-`$` pair is math only the pandoc way (no space inside the `$`s, no digit right after either): `$5 and $10` and `R$ 10` stay money |
| Diagrams      | ` ```mermaid ` fence                                  | lazy-loaded; drawn once the closing fence arrives; themed from tokens, follows light/dark; parse errors keep the code visible                                  |
| Emoji         | `:rocket:`                                            | shortcodes only                                                                                                                                                |
| Headings      | `#` ... `######`                                      | scaled down for chat; no ids                                                                                                                                   |

## Bundle

The heavy parts are behind dynamic imports in `lazy.ts`, so they ship as separate chunks fetched only when a message needs them: `katex` (JS + CSS + fonts) on `$$`, `mermaid` on a closed ` ```mermaid ` fence, highlight.js on a labelled code fence, the emoji table on a `:shortcode:`. Until a chunk arrives the text shows plain, then upgrades in place. The core (GFM, tables, alerts) is always bundled.

## Notes

- Single newlines inside a paragraph render as line breaks (chat convention).
- Not an editor: keep Tiptap for editing.
