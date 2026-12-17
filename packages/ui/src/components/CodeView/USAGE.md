# CodeView

Read-only code with line numbers, optional syntax highlighting and a Copy button. For a whole file on a screen; fenced code inside text is `Markdown`.

## Import

```tsx
import { CodeView } from "@polvo/ui";

<CodeView label="src/index.ts" language="typescript" text={source} />;
```

## Props

| Prop                | Type     | Default   | Notes                                                           |
| ------------------- | -------- | --------- | --------------------------------------------------------------- |
| `text`              | `string` | required  | the source                                                      |
| `label`             | `string` | required  | accessible name of the scroll region                            |
| `language`          | `string` | -         | a `lowlight` `common` grammar name; none or unknown stays plain |
| `copyText`          | `string` | `text`    | what Copy puts on the clipboard                                 |
| `highlightMaxBytes` | `number` | `200_000` | past this the text stays plain                                  |
| `highlightMaxLines` | `number` | `5_000`   | past this the text stays plain                                  |
| `className`         | `string` | -         | merged onto the root                                            |

## Behavior

- Plain numbered lines render at once; the grammar loads lazily (`lazy.ts`, a separate chunk) and the highlighted tree replaces the plain text. No language auto-detect.
- Line numbers sit in a separate `aria-hidden`, `user-select: none` column: never selected, never copied.
- Long lines scroll horizontally in the `polvo-scroll` container; the gutter stays pinned.
- Token colors are `--polvo-code-*`, the same rules `Markdown` and `Diff` use (`Markdown.css`).
