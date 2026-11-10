<!--
TEMPLATE for packages/ui/src/components/<Name>/USAGE.md. Copy, fill every section, delete this comment.
Agents read these files to pick blocks instead of inventing markup: be exact, short, copy-pasteable.
Keep each section to what is true in the code. No prose padding.
-->

# <Name>

One sentence: what it is and when to use it. Second sentence only if there is a "use X instead" case.

## Import

```tsx
import { <Name> } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in site template + apps/web).

## Props

| Prop      | Type                          | Default       | Notes                       |
| --------- | ----------------------------- | ------------- | --------------------------- |
| `variant` | `"a" \| "b"`                  | `"a"`         | what it changes             |
| `...rest` | native `<element>` attributes | -             | passed through; ref forwarded |

List every prop. State controlled/uncontrolled rules if any.

## Examples

```tsx
<Name prop="x">Minimal</Name>
```

```tsx
// one realistic example (form field, with handler, etc.)
```

## Do / Don't

- Do: ...
- Don't: ... (e.g. don't wrap in a raw `<div>` styled by hand; don't use a native control instead)

## Theming hooks

Tokens read (override on `:root` in your CSS file):
`--polvo-surface`, `--polvo-border`, ... (only the ones this component uses)

Stable class names (restyle with plain unlayered CSS, no `!important`):

| Class                 | Element / state             |
| --------------------- | --------------------------- |
| `.polvo-<name>`         | root                        |
| `.polvo-<name>--<mod>`  | modifier                    |
| `.polvo-<name>__<part>` | inner part                  |

State attributes used for styling (stable): `[aria-selected]`, `[data-active]`, `:disabled`, ...

```css
/* example override: your site's theme.css */
.polvo-<name>--primary { border-radius: var(--polvo-radius-full); }
```

## Accessibility

- Role / semantics, label requirements
- Keyboard map (key -> action)
- Focus behavior; ARIA attributes managed by the component
