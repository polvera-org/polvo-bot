# Screen

One routed view: a bar that stays put (back, title, actions), a body that scrolls, and optionally a pinned footer and a floating action. In the app, use `PageScaffold` from `apps/web/src/components` instead: it is this component wired to the router (back, FAB on a phone).

## Import

```tsx
import { Screen } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop           | Type                             | Default     | Notes                                                              |
| -------------- | -------------------------------- | ----------- | ------------------------------------------------------------------ |
| `title`        | `ReactNode`                      | required    | the screen's `h1`, one line                                        |
| `bar`          | `boolean`                        | `true`      | `false`: no bar; the title stays as a visually hidden `h1`         |
| `subtitle`     | `ReactNode`                      | -           | one muted line under the title (a status, a count)                 |
| `belowBar`     | `ReactNode`                      | -           | a full-width line directly under the bar (a status that needs room) |
| `leading`      | `ReactNode`                      | -           | start of the bar: the back button on a screen that is not a root   |
| `media`        | `ReactNode`                      | -           | before the title: an avatar or an icon                             |
| `actions`      | `ReactNode`                      | -           | end of the bar: at most two icon buttons, or one and a "more" menu |
| `titleAction`  | `{ label, onClick }`             | -           | makes media + title + subtitle one button                          |
| `description`  | `ReactNode`                      | -           | one or two muted sentences at the top of the body                  |
| `footer`       | `ReactNode`                      | -           | pinned under the body: a Save bar, a composer                      |
| `fab`          | `ReactNode`                      | -           | a `Fab`, floated bottom end                                        |
| `width`        | `"reading" \| "wide" \| "stepped" \| "full"` | `"reading"` | 720px, 960px, 720px stepping up to 1100px with the window, edge to edge |
| `padded`       | `boolean`                        | `true`      | off for a canvas or a body that manages its own padding            |
| `bodyRef`      | `Ref<HTMLDivElement>`            | -           | the scrolling element                                              |
| `onBodyScroll` | `UIEventHandler<HTMLDivElement>` | -           |                                                                    |
| `...rest`      | native `<section>` attributes    | -           | `ref` forwarded                                                    |

## Examples

```tsx
<Screen
  title="Skills"
  leading={
    <IconButton label="Back" variant="ghost" onClick={back}>
      <ArrowLeft />
    </IconButton>
  }
  actions={
    <Button variant="primary" onClick={create}>
      New skill
    </Button>
  }
  description="What your agents know how to do."
>
  <RowGroup>…</RowGroup>
</Screen>
```

```tsx
// a thread: the header opens the profile, the composer is pinned
<Screen
  title="Researcher"
  subtitle="Working…"
  media={<AgentAvatar seed={agent.id} name={agent.name} size="sm" />}
  titleAction={{ label: "Researcher, open profile", onClick: openProfile }}
  footer={<Composer />}
  padded={false}
>
  …
</Screen>
```

## Do / Don't

- Do: give the screen a parent `Screen` container with a height (it fills 100% and scrolls inside).
- Do: keep the bar to one line; long explanations go in `description`.
- Don't: nest a `Screen` in a `Screen`, or put a second scroll region in the body.
- Don't: put more than one primary action in the bar.

## Theming hooks

Tokens: `--polvo-bg`, `--polvo-border`, `--polvo-text`, `--polvo-text-muted`, `--polvo-reading-max`, `--polvo-page-max`, `--polvo-page-gutter`, `--polvo-space-*`, `--polvo-hover-overlay`, `--polvo-active-overlay`.

| Class                                              | Element                    |
| -------------------------------------------------- | -------------------------- |
| `.polvo-screen`                                    | root                       |
| `.polvo-screen--reading/--wide/--stepped/--full/--flush` | width and padding variants |
| `.polvo-screen__bar/__leading/__heading/__actions` | the bar                    |
| `.polvo-screen__media/__titles/__title/__subtitle` | heading parts              |
| `.polvo-screen__body/__column/__description`       | the scrolling body         |
| `.polvo-screen__footer/__fab`                      | pinned slots               |

## Accessibility

- The root is a `<section>`; the title is the page's only `h1`.
- `bar={false}` is for a screen whose controls the app puts in its own top bar (a chat on a wide
  screen): the bar's slots are not drawn, and the title is kept as an `h1` with `polvo-sr-only`.
- Focus order follows the bar: back, title (when it is a button), actions, then the body, then the footer.
- `titleAction.label` is the button's whole name; say where it goes ("Researcher, open profile").
- With `titleAction`, the heading's content lets pointer clicks through to that button. A link or
  button inside the title or subtitle is the exception: it keeps its own clicks.
- Bar controls must be at least 44px; the kit's `IconButton` at `md` is.
