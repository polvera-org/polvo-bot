# PolvoCharacter

Polvo, and every agent drawn in the same grammar: one flat body, round-capped tentacles in the
same colour, an ink face of two dots and a line, and at most one accessory. It replaces neither
`Polvera` nor `AgentAvatar` yet; the app still uses those. It is the direction chosen in
`docs/design/moodboard-a`, ported from that prototype, and a test keeps the port drawing exactly
what the prototype draws.

`expression` is the agent's state. Every state changes the face and the silhouette, and most add
one glyph beside the head, so a state is never carried by colour alone.

## Import

```tsx
import { PolvoCharacter, PolvoIcon, PolvoWordmark, PolvoMotion } from "@polvo/ui";
import { generatePolvoAgent, generatePolvoTeam, POLVO_ROLES } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app. The engine itself is the
`@polvo/character` package ([README](../../../../character/README.md)); the kit re-exports it, so
apps import everything from `@polvo/ui`.

## Props

| Prop         | Type                   | Default             | Notes                                                                  |
| ------------ | ---------------------- | ------------------- | ---------------------------------------------------------------------- |
| `spec`       | `Partial<PolvoSpec>`   | Polvo               | who to draw: `color`, `head`, `accessory`, `name`, seeded face values  |
| `size`       | `number`               | `96`                | pixels; also picks the detail tier                                     |
| `detail`     | `PolvoTier`            | from `size`         | force `full`, `mid`, `small` or `tiny`                                 |
| `expression` | `PolvoExpression`      | `"idle"`            | `idle happy thinking working needs done sleeping listening talking failed hello` |
| `animated`   | `boolean`              | `true`              | `false` never moves                                                    |
| `quiet`      | `boolean`              | `false`             | head and eyes only, never moving                                       |
| `mouth`      | `boolean`              | `true`              |                                                                        |
| `glyph`      | `boolean`              | `true`              | the state glyph beside the head                                        |
| `alive`      | `boolean`              | `false`             | a life of its own: follows the pointer, idle play, reacts to a tap     |
| `label`      | `string`               | `"<name>, <state>"` | `""` makes it decorative                                               |
| `ref`        | `PolvoCharacterHandle` | -                   | `say(text, { wave, onWord, onEnd })`, `emote(state, seconds)`, `hop()` |

`listening` is for a call, while the person speaks: attentive eyes, a quiet mouth, the body
nearly still, and no glyph.

`alive` is for the one place a character is the centre of attention, such as a hero. Its eyes
follow the cursor and the body leans a little; the hand on the cursor's side turns toward it when
it is close; a tap or click makes it hop. Left alone it looks around, blinks twice, hops, thinks
or waves now and then (`createPolvoIdle`: one thing at a time, a rest after each, a cooldown per
kind, never the same thing twice in a row). It only plays expressions that claim nothing: never
"needs you", "done" or "failed". Play never changes `expression`, the name or `data-expression`.
Nothing of it runs with motion off, off screen or in a hidden tab.

Detail tiers: 80 px and up draws 8 tentacles and every glyph; 45 to 79 draws 6; 29 to 44 draws 4
and only the three badges (needs you, done, failed); 28 and under draws 4 nubs and no glyph.

`PolvoIcon` (`size`, `bare`, `expression`, `label`) is the app icon: the engine's own small
drawing of Polvo on an ink tile. `PolvoWordmark` (`height`, `label`) is the drawn lowercase
`polvo`; it takes `currentColor`.

## Examples

```tsx
<PolvoCharacter expression="working" size={48} />

<PolvoCharacter spec={generatePolvoAgent("scout", POLVO_ROLES[3])} expression="done" size={40} />

const polvo = useRef<PolvoCharacterHandle>(null);
polvo.current?.say("Hi, I'm Polvo!", { wave: true, onWord: (i) => light(i) });

<PolvoMotion motion={playing}>…every character inside follows the switch…</PolvoMotion>
```

## Do / Don't

- Do give the state in words next to a small avatar. Under 29 px there is no glyph.
- Do keep sky for Polvo. Agents take one of the eight crayons (`POLVO_TEAM_COLORS`).
- Don't put the character on an approval card or any screen that asks for access: consent
  surfaces stay plain.
- Don't add gradients, outlines, shadows or opacity around it. It is printed on the page.
- Don't set `alive` on an avatar in a list or a chat. There a face shows the agent's state, and
  a wave or a hop would say something that is not happening.

## Theming hooks

All colours are tokens in `theme/tokens.css`: `--polvo-char-ink` (the face), `--polvo-char-sky`
and the eight crayons, `--polvo-char-lime` / `--polvo-char-lime-rim` (needs you),
`--polvo-char-flame` (failed), and `--polvo-char-fg` / `--polvo-char-bg` (accessories and glyphs
off the body; they follow the page's text and background). A scope that sets its own text and
background re-declares the last two.

## Accessibility

- `role="img"` with a name that includes the state, unless `label=""`.
- Under "reduce motion" every state is one still pose and `say` reports the whole line at once.
  `PolvoMotion` gives a page its own pause control.
- Only characters on screen are animated.
