# AgentAvatar

An agent, drawn in its character style: by default `silhouette`, a familiar flat shape (a ghost, a mug, a bunny...) in one muted colour, with the ink face every agent shares. Same seed → same agent, on every screen and on the landing page. Use it for agents. For people and spaces use `Avatar`.

Flat solid colour only, and no tile behind it: the character sits on the page directly. A state's badge may reach past the square.

## Import

```tsx
import { AgentAvatar, AgentCharacter, silhouetteSpecForSeed } from "@polvo/ui";
```

Styles: `import "@polvo/ui/styles.css"` once per app.

## One seed, one character

The agent's `avatarSeed` is the one source of how it looks. Pass it everywhere (in the web app, `agentSeed(agent)` from `lib/agents.ts`: the saved seed, else the slug, else the name); never an id or a list position. Seeds are normalised, so "Polvo", " polvo " and "POLVO" are one character. The seed `polvo` (and an empty one) is Polvo itself, the lagoon octopus of the app icon; Ori, the main agent the bundles ship, is drawn as it too. The API saves `polvo` for a space's first agent made without a seed and a random one for the rest; the owner can type, randomize or reset it in the agent editor; renaming never changes it.

## Props

| Prop       | Type                                                                                                 | Default   | Notes                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------- |
| `seed`     | `string`                                                                                             | required  | the agent's avatar seed (normalised); empty or `polvo` → Polvo                          |
| `name`     | `string`                                                                                             | -         | accessible name (`role="img"`); omit → decorative, `aria-hidden`                        |
| `size`     | `"xs" \| "sm" \| "md" \| "lg" \| "xl" \| "2xl" \| number`                                            | `"md"`    | 20 / 24 / 32 / 40 / 96 / 128 px, or a pixel number (square, set inline). Chat list: 44  |
| `state`    | `"idle" \| "thinking" \| "working" \| "needs-you" \| "done" \| "failed" \| "sleeping" \| "talking"` | `"idle"`  | what the agent is doing: a face, and a badge for three states (below)                   |
| `animated` | `boolean` | `false` | live (`AgentCharacter`, one animation loop each). Pass it where one character is the focus; in a list only while busy (`state` not `idle`/`sleeping`). Off under "reduce motion" |
| `mood`     | `"neutral" \| "calm" \| "happy" \| "sleepy" \| "surprised" \| "playful"`                             | -         | while `idle` only: `happy` and `playful` smile, `sleepy` sleeps; any other state wins   |
| `detail`   | `"tiny" \| "small" \| "mid" \| "full"`                                                               | from size | kept for callers; written as `data-detail` only                                          |
| `look`     | `PolvoPresetId \| Partial<PolvoSpec>`                                                                | -         | `"polvo"` draws Polvo whatever the seed; a team preset id its seed. Spec parts are ignored |
| `characterStyle` | `string \| null`                                                                              | -         | `agent.characterStyle`. Null, `polvo`, `dither`, unknown: `silhouette`. Another registered style: its still `avatar()` picture |
| `characterLook`  | `Record<string, unknown> \| null`                                                             | -         | that other style's stored look. Never read for `silhouette`: the seed decides           |
| `...rest`  | native `<span>` attributes                                                                           | -         | `ref` forwarded; `className` merged last                                                |

`state` also accepts the old names `waiting` (= `needs-you`) and `error` (= `failed`). The root keeps `data-state` as you passed it and adds `data-expression`, `data-style`, `data-shape` and `data-color`.

### States

| State       | Means                          | Face                          | Badge (above 28px) |
| ----------- | ------------------------------ | ----------------------------- | ------------------ |
| `idle`      | nothing to report              | open eyes                     | none               |
| `thinking`  | reading, planning              | eyes up to one side           | none               |
| `working`   | doing the job                  | eyes low, on the work         | none; a turning sky ring at every size (a still ring under reduce motion) |
| `needs-you` | waiting on the owner           | wide eyes                     | lime `!`           |
| `done`      | finished                       | `^ ^`                         | check              |
| `failed`    | it broke                       | sad eyes                      | flame `×`          |
| `sleeping`  | paused, scheduled for later    | closed eyes                   | none               |
| `talking`   | writing to you right now       | a small open mouth            | none               |

The state never changes the body colour. Say it in words next to the avatar too ("Needs you"): the drawing is a cue, not the only signal.

### Looks

`silhouetteSpecForSeed(seed)` is the drawing for a seed: one of seventeen shapes (the octopus is Polvo's alone), one of twelve muted colours, a small tilt, a wobble and the eye size. A few seeds are fixed in `SILHOUETTE_PRESETS`, matched by name and by the seed older builds saved:

| Seeds                              | Look            |
| ---------------------------------- | --------------- |
| `polvo`, empty, `ori`, `otto-lead` | lagoon octopus  |
| `mila`, `scout-researcher`         | sage bunny      |
| `vero`, `wren-reviewer`            | slate cat       |
| `pixel`, `pixel-page-maker`        | ochre star      |
| `pena`, `quill-writer`             | mauve bubble    |
| `iza`, `juno-planner`              | clay acorn      |
| `ayan`, `bram-builder`             | moss mug        |
| `noor`, `noor-clarifier`           | lilac ghost     |
| `sweep`, `sweep-operator`          | oat cloud       |
| `brain`                            | rose brain      |

## Examples

```tsx
<AgentAvatar seed={agentSeed(agent)} name={agent.name} size="sm" />
```

```tsx
// a chat list row: still, the state on its face and (at 44px) its badge
<ChatRow
  avatar={<AgentAvatar seed={agentSeed(agent)} size={44} state={agent.state} />}
  name={agent.name}
  preview={agent.state === "needs-you" ? "Needs you" : lastMessage}
/>
```

```tsx
// Polvo itself, whatever else is on screen (loading, an empty space)
<AgentAvatar seed="polvo" size={72} state="thinking" />
```

```tsx
// option icon in a Select (decorative: the option label names it)
const options = agents.map((a) => ({
  value: a.id,
  label: a.name,
  icon: <AgentAvatar seed={agentSeed(a)} size="xs" />,
}));
```

For a hero where the character is the centre of attention (it follows the pointer, it speaks), use `AgentCharacter` (below).

## Character styles

This build ships `silhouette` (the default) and `polvo` (the octopus engine, still drawn by `PolvoCharacter`). `styleIdFor(agent.characterStyle)` is the style an agent is drawn in: rows saved with `polvo` or the removed `dither` keep their data and draw as `silhouette`. A style registered with `registerStyle` draws its own still picture; a lazy one swaps in when it loads.

## AgentCharacter

The same agent drawn live by its style's `mount`: it blinks and moves, shows `state`, `emotion` and a voice `level`, and with `alive` it notices the pointer (the eyes come forward as the pointer nears: 2.5D). For a hero; lists use `AgentAvatar`. `useCharacterCues(expression)` gives a page the octopus's old cues (`say`, `hop`, `emote`) for it: spread its `props` over the character.

| Prop             | Type                                                | Default  | Notes                                                                 |
| ---------------- | --------------------------------------------------- | -------- | --------------------------------------------------------------------- |
| `seed`           | `string`                                            | required | the agent's avatar seed                                               |
| `name`           | `string`                                            | -        | accessible name (`role="img"`); omit → decorative                     |
| `size`           | `number`                                            | `96`     | pixels, square; page CSS may set `width`/`height` and it redraws      |
| `characterStyle` | `string \| null`                                    | default  | the agent's style, through `styleIdFor`                               |
| `characterLook`  | `Record<string, unknown> \| null`                   | -        | another style's stored look; never read for `silhouette`              |
| `state`          | `"idle" \| "listening" \| "thinking" \| "talking"` | `idle`   |                                                                       |
| `emotion`        | `Emotion \| null`                                   | `null`   | `happy`, `hello`, `failed`, `needs`, `done`, `sleeping`, `working`    |
| `level`          | `number`                                            | `0`      | voice loudness 0..1 while `talking`: opens the mouth                  |
| `alive`          | `boolean`                                           | `false`  | follows the pointer (`followPointer`). Off with motion off, on touch and under 48 px |

```tsx
const cues = useCharacterCues("idle");
<AgentCharacter seed={agentSeed(lead)} size={160} alive {...cues.props} name={lead.name} />
```
