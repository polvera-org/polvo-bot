# DESIGN.md template

Read this when writing or rewriting a project's DESIGN.md. Keep the result under about 120 lines: concrete values and rules a builder can copy as they are, not adjectives. If the project already has a DESIGN.md, change it in place instead of starting over.

```markdown
# <Product>: visual system

- **Brand source:** <where the brand notes live, or "none yet">
- **In one line:** <the look, e.g. "Quiet paper surfaces, crisp ink, one warm accent for the main action.">

## 1. Colour tokens

Every colour is a token; nothing else holds a raw colour value.

| Token | Light | Dark | Job |
| --- | --- | --- | --- |
| `--bg` | #… | #… | the page |
| `--surface` | #… | #… | a band or a raised area |
| `--ink` | #… | #… | text and headings |
| `--ink-muted` | #… | #… | secondary text |
| `--rule` | #… | #… | 1 px dividers |
| `--accent` | #… | #… | the main action, and nothing else |
| `--danger` / `--ok` | #… | #… | states only |

## 2. Type

- **Display:** <font stack>, weights, tracking, line height about 1.1.
- **Body:** <font stack>, 15 to 16 px base, line height about 1.5, lines no wider than about 65 characters.
- **Mono or data:** <font stack>, when the product shows code or figures.
- **Scale:** <the sizes, e.g. 12, 14, 16, 20, 28, 40>.

## 3. Layout and spacing

- Maximum content width: <e.g. 960 or 1120 px>.
- Spacing scale: <e.g. 4 px steps>.
- Breakpoints: <e.g. 640 px and 1024 px>.
- Prefer lists separated by thin rules and full-width bands over grids of bordered cards.

## 4. Components

- One main button style; secondary actions are quiet (text or outline).
- <inputs, menus, dialogs, lists: the few rules that make them consistent>
- Hover never hides the active or selected state.

## 5. Motion

- Short and quick (about 150 to 220 ms, ease-out), only where it explains a change.
- Respect reduced-motion settings.

## 6. Never do

- <three to five things this project must avoid, each specific>
```
