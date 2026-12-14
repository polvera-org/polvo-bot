# ChatRow

One conversation in the chat list: avatar, name, last line, time, unread. `ChatList` holds the rows.

## Import

```tsx
import { ChatList, ChatRow } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

### ChatRow

| Prop            | Type                                             | Default     | Notes                                                 |
| --------------- | ------------------------------------------------ | ----------- | ----------------------------------------------------- |
| `name`          | `ReactNode`                                      | required    | one line                                              |
| `avatar`        | `ReactNode`                                      | required    | 44px slot                                             |
| `preview`       | `ReactNode`                                      | -           | last line, or what is going on now                    |
| `previewPrefix` | `ReactNode`                                      | -           | quiet prefix: "You: "                                 |
| `tone`          | `"default" \| "accent" \| "warning" \| "danger"` | `"default"` | busy / needs you / went wrong                         |
| `typing`        | `boolean`                                        | `false`     | animated dots before the preview                      |
| `time`          | `ReactNode`                                      | -           | "14:05", "Tue", "Oct 25"                              |
| `meta`          | `ReactNode`                                      | -           | quiet word before the time: "3 chats"                 |
| `unread`        | `number`                                         | `0`         | 0 hides the badge                                     |
| `attention`     | `boolean`                                        | `false`     | a warning dot instead of the count                    |
| `selected`      | `boolean`                                        | `false`     | the open conversation (`aria-current="page"`)         |
| `href`          | `string`                                         | -           | renders a link; add `onClick` for client-side routing |
| `onClick`       | `(event) => void`                                | -           |                                                       |
| `actionLabel`   | `string`                                         | name        | full sentence for screen readers                      |
| `compact`       | `boolean`                                        | `false`     | one thin line: small mark, name, short `time`; for nested chats |
| `...rest`       | native `<li>` attributes                         | -           | `ref` forwarded                                       |

### ChatList

`title` (optional group heading), `aria-label`, children = `ChatRow`s.

## Examples

```tsx
<ChatList aria-label="Agents">
  <ChatRow
    avatar={<AgentAvatar seed={a.id} name={a.name} size={44} state="working" />}
    name="Researcher"
    typing
    tone="accent"
    preview="Working…"
    time="14:05"
    href="/chat/…"
    actionLabel="Researcher, working"
  />
  <ChatRow avatar={…} name="Lesson Writer" tone="warning" attention preview="Needs your OK" time="13:40" href="…" />
  <ChatRow avatar={…} name="Zine Editor" unread={2} preview="Draft is ready for a look." time="Tue" href="…" />
</ChatList>
<ChatList title="Routines">…</ChatList>
```

## Do / Don't

- Do: one line of preview. State replaces the last line; it never adds a second one.
- Do: pass `actionLabel` when state matters ("Researcher, working, 2 unread").
- Don't: put buttons or menus inside a row. Actions live in the thread.

## Theming hooks

Tokens: `--polvo-text`, `--polvo-text-muted`, `--polvo-text-subtle`, `--polvo-accent`, `--polvo-warning`, `--polvo-danger`, `--polvo-selected-bg`, `--polvo-hover-overlay`, `--polvo-active-overlay`, `--polvo-radius-xl`.

| Class                                                                | Element                          |
| -------------------------------------------------------------------- | -------------------------------- |
| `.polvo-chat-list`, `__title`, `__rows`                              | list                             |
| `.polvo-chat-row`, `--selected/--unseen/--accent/--warning/--danger` | row                              |
| `.polvo-chat-row__action`                                            | the link/button covering the row |
| `.polvo-chat-row__avatar/__text/__name/__time/__preview/__prefix`    | parts                            |

## Accessibility

- The row is an `<li>` with one link (or button) covering it; min height 68px.
- Selected is a fill, hover is an overlay, so a hovered selected row still reads as selected.
- The typing dots stop under `prefers-reduced-motion`; the preview text still says what is happening.
