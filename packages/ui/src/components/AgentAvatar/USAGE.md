# AgentAvatar

An agent, drawn by the Polvo character engine: a blob body grown from the agent's seed, in its own crayon, with at most one accessory. Same seed → same agent, on every screen and on the landing page. Use it for agents. For people and spaces use `Avatar`.

Flat solid colour only, and no tile behind it: the character sits on the page directly. A glyph or a raised arm may reach past the square.

## Import

```tsx
import { AgentAvatar, POLVO_PRESETS, agentAvatarSpec } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## Props

| Prop       | Type                                                                                                 | Default   | Notes                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------- |
| `seed`     | `string`                                                                                             | required  | drives the look; pass `avatarSeed ?? name`; empty → Polvo                               |
| `name`     | `string`                                                                                             | -         | accessible name (`role="img"`); omit → decorative, `aria-hidden`                        |
| `size`     | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "2xl" \| number`                                            | `"md"`    | 20 / 24 / 32 / 40 / 96 / 128 px, or a pixel number (square, set inline). Chat list: 44  |
| `state`    | `"idle" \| "thinking" \| "working" \| "needs-you" \| "done" \| "failed" \| "sleeping" \| "talking"` | `"idle"`  | what the agent is doing: a face, a pose and a glyph (below)                             |
| `animated` | `boolean`                                                                                            | by size   | on from 45px up, off below, so lists stay still. Always off under "reduce motion"       |
| `mood`     | `"neutral" \| "calm" \| "happy" \| "sleepy" \| "surprised" \| "playful"`                             | -         | while `idle` only: `happy` and `playful` smile, `sleepy` sleeps; any other state wins   |
| `detail`   | `"tiny" \| "small" \| "mid" \| "full"`                                                               | from size | override the tier when CSS, not `size`, decides the rendered size                       |
| `look`     | `PolvoPresetId \| Partial<PolvoSpec>`                                                                | -         | override what the seed draws: `"polvo"` for the main agent, or parts of a spec          |
| `characterStyle` | `string \| null`                                                                              | -         | `agent.characterStyle`. Null / `polvo`: the octopus. Another style: its still `avatar()` picture (no state, mood or motion); the octopus while it loads or if it cannot |
| `characterLook`  | `Record<string, unknown> \| null`                                                             | -         | `agent.characterLook`; null or another style's: drawn from the seed                    |
| `...rest`  | native `<span>` attributes                                                                           | -         | `ref` forwarded; `className` merged last                                                |

`state` also accepts the old names `waiting` (= `needs-you`) and `error` (= `failed`). The root keeps `data-state` as you passed it and adds `data-expression`.

### States

| State       | Means                          | Glyph            |
| ----------- | ------------------------------ | ---------------- |
| `idle`      | nothing to report              | none             |
| `thinking`  | reading, planning              | dots             |
| `working`   | doing the job                  | spinner          |
| `needs-you` | waiting on the owner: lime     | lime alert       |
| `done`      | finished                       | check            |
| `failed`    | it broke: flame                | flame cross      |
| `sleeping`  | paused, scheduled for later    | zz               |
| `talking`   | writing to you right now       | speech mark      |

The state never changes the body colour. Say it in words next to the avatar too ("Needs you"): the drawing is a cue, not the only signal.

### Size tiers

| Tier    | Size    | Draws                                                                    |
| ------- | ------- | ------------------------------------------------------------------------ |
| `tiny`  | ≤ 28px  | head, face and a few thick arms. No glyph: the face carries the state    |
| `small` | ≤ 44px  | the same, plus the three glyphs that matter: needs-you, done, failed     |
| `mid`   | ≤ 79px  | every glyph, more arms                                                   |
| `full`  | larger  | everything                                                               |

### Looks

`agentAvatarSpec(seed)` is the drawing for a seed: one of eight crayons, a blob body grown from the seed (sometimes two-toned, now and then a face quirk), an accessory. Sky is kept for Polvo. The bundled team has fixed crayons and accessories in `POLVO_PRESETS`, matched by their saved seeds; each body is its seed's blob:

| Preset  | Seed               | Look                     |
| ------- | ------------------ | ------------------------ |
| `polvo` | `otto-lead`, empty | sky, no accessory        |
| `scout` | `scout-researcher` | sun, glasses             |
| `pixel` | `pixel-page-maker` | rose, beret              |
| `quill` | `quill-writer`     | lilac, pencil            |
| `juno`  | `juno-planner`     | leaf, cap                |
| `noor`  | `noor-clarifier`   | coral, sprout            |
| `sweep` | `sweep-operator`   | stone, headset           |
| `bram`  | `bram-builder`     | moss, visor              |
| `wren`  | `wren-reviewer`    | sand, no accessory       |

## Examples

```tsx
<AgentAvatar seed={agent.avatarSeed ?? agent.name} name={agent.name} size="sm" />
```

```tsx
// a chat list row: still, the state on its face and (at 44px) its glyph
<ChatRow
  avatar={<AgentAvatar seed={agent.avatarSeed ?? agent.name} size={44} state={agent.state} />}
  name={agent.name}
  preview={agent.state === "needs-you" ? "Needs you" : lastMessage}
/>
```

```tsx
// the main agent, whatever its saved seed
<AgentAvatar seed={lead.avatarSeed} look="polvo" size="xl" state={run.active ? "working" : "idle"} />
```

```tsx
// option icon in a Select (decorative: the option label names it)
const options = agents.map((a) => ({
  value: a.id,
  label: a.name,
  icon: <AgentAvatar seed={a.avatarSeed ?? a.name} size="xs" />,
}));
```

For a hero where the character is the centre of attention (it follows the pointer, it speaks), use `PolvoCharacter` with `spec={agentAvatarSpec(seed)}`.

## Character styles

`polvo` is the only style this build ships, and the editor no longer offers a choice. The
`characterStyle` and `characterLook` props stay for the style contract: a style registered with
`registerStyle` draws its still picture, a lazy one swaps in when it loads. Any other id, such as
`dither` saved by an older build, draws the octopus.
