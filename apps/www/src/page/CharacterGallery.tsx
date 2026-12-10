/*
 * `/waitlist?characters`: the character style's range under the fold, for review. The team live
 * (they notice the pointer), then each shape once, every shape in every colour, and a row of
 * agents picked only by their names. Off unless the link asks for it.
 */
import {
  AgentAvatar,
  AgentCharacter,
  SILHOUETTE_COLORS,
  SILHOUETTE_SHAPES,
  SILHOUETTE_SHAPE_TABLE,
  SILHOUETTE_STYLE_ID,
  silhouetteLookOf,
  silhouetteSpecForSeed,
  type SilhouetteColor,
  type SilhouetteShapeId,
} from "@polvo/ui";

import { WAITLIST } from "../content";

/** The style the waitlist draws its characters in. */
export const CHARACTER_STYLE = SILHOUETTE_STYLE_ID;

/** Whether the page's query asks for the gallery (`?characters`). */
export function showsGallery(search: string): boolean {
  return new URLSearchParams(search).has("characters");
}

/** The bundled team, by the avatar seed each is saved with (packages/bundles/content/agents). */
const TEAM: readonly (readonly [string, string])[] = [
  ["Ori", "otto-lead"],
  ["Mila", "scout-researcher"],
  ["Vero", "wren-reviewer"],
  ["Pixel", "pixel-page-maker"],
  ["Pena", "quill-writer"],
  ["Iza", "juno-planner"],
  ["Ayan", "bram-builder"],
];

const NAMES =
  "Atlas Bea Cora Dax Echo Fern Gus Hana Ivo Jade Kit Lumi Nia Oto Pia Quin Rui Sol Tess Uma Vik Wes Yara Zed".split(
    " ",
  );

/** A look of one shape in one colour, as a stored look. */
function lookOf(shape: SilhouetteShapeId, color: SilhouetteColor): Record<string, unknown> {
  const spec = { ...silhouetteSpecForSeed(shape), shape, color, tilt: 0 };
  return silhouetteLookOf(spec) as unknown as Record<string, unknown>;
}

const colourOf = (i: number): SilhouetteColor => SILHOUETTE_COLORS[i % SILHOUETTE_COLORS.length]!;

export function CharacterGallery() {
  const g = WAITLIST.gallery;
  return (
    <section className="wrap wl-gallery" aria-labelledby="wl-gallery-heading">
      <h2 id="wl-gallery-heading">{g.heading}</h2>
      <p className="lede">{g.lede}</p>

      <h3>{g.team}</h3>
      <ul className="wl-gallery__team">
        {TEAM.map(([name, seed]) => (
          <li key={seed}>
            <AgentCharacter seed={seed} characterStyle={CHARACTER_STYLE} size={112} alive name={name} />
            <span>{name}</span>
          </li>
        ))}
      </ul>

      <h3>{g.shapes}</h3>
      <ul className="wl-gallery__shapes">
        {SILHOUETTE_SHAPES.map((shape, i) => (
          <li key={shape}>
            <AgentAvatar
              seed={shape}
              characterStyle={CHARACTER_STYLE}
              characterLook={lookOf(shape, colourOf(i))}
              size={72}
            />
            <AgentAvatar
              seed={shape}
              characterStyle={CHARACTER_STYLE}
              characterLook={lookOf(shape, colourOf(i))}
              size="sm"
            />
            <span>{SILHOUETTE_SHAPE_TABLE[shape].name}</span>
          </li>
        ))}
      </ul>

      <h3>{g.colours}</h3>
      <div className="wl-gallery__matrix">
        {SILHOUETTE_SHAPES.flatMap((shape) =>
          SILHOUETTE_COLORS.map((color) => (
            <AgentAvatar
              key={`${shape}-${color}`}
              seed={shape}
              characterStyle={CHARACTER_STYLE}
              characterLook={lookOf(shape, color)}
              size="lg"
            />
          )),
        )}
      </div>

      <h3>{g.seeded}</h3>
      <ul className="wl-gallery__seeded">
        {NAMES.map((name) => (
          <li key={name}>
            <AgentAvatar seed={name} characterStyle={CHARACTER_STYLE} size={48} />
            <span>{name}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
