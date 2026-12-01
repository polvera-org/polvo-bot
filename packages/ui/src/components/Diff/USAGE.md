# Diff

One file's changes: its path and `+4 −3`, then its lines in a mono box. Added and removed lines carry
a sign and a tint (`--polvo-diff-add-bg`, `--polvo-diff-del-bg`). Lines never wrap: a long one
scrolls sideways inside the box, never the page. No line numbers: callers pass blocks of lines.

```tsx
import { Diff, DiffCounts, FilePath } from "@polvo/ui";

<Diff path="site/src/lib/date.ts" hunks={[lines]} />
<Diff path=".env.local" note="Contents not shown: a sensitive file" />
<DiffCounts added={4} removed={3} />
<FilePath path="site/src/lib/date.ts" />
```

| Prop | Type | Notes |
| --- | --- | --- |
| `path` | `string` | folder quiet, name in ink (`FilePath`) |
| `hunks` | `DiffLine[][]` | each `{ kind: "same" \| "added" \| "removed", text }`; blocks are set apart by a rule |
| `note` | `string` | with no lines: why ("Contents not shown" by default) |

## Accessibility

The box is a focusable region named "Changes in <path>"; each added or removed line also says
"Added:" or "Removed:" to a screen reader, so colour is never the only signal.
