# Licensing

Polvo is free software under the **GNU Affero General Public License, version 3 only**
(`AGPL-3.0-only`). The full text is in [LICENSE](../LICENSE). Every `package.json` in this
repository names the same licence.

This page explains the licence in plain words. It is a summary, not legal advice, and it does not
change the licence. If the two ever disagree, the licence text wins.

## What it means for you

### You run Polvo for yourself

You may run it on your own computer or server, for any purpose, at no cost. Nothing has to be
published, and nobody has to be told. This is the complete product, not a trial.

### You change the code

You may change anything. What you owe depends on what you do with your version:

- **You keep it to yourself.** You owe nothing.
- **You give copies to someone else.** They get it under the AGPL too. You give them the source
  code of your version, keep the licence and copyright notices, and say what you changed.

### You run it for other people

This is the part that makes the AGPL different from the GPL (section 13 of the licence).

If you **changed** Polvo and other people use your version over a network, for example as a hosted
service, you must offer those people the source code of your version, at no charge. A link in the
app to a public repository is a common way to do it.

If you host an unchanged copy, section 13 asks nothing more of you. Pointing people at this
repository is still good manners.

### What you make with Polvo

The licence covers Polvo's code. It does not cover your chats, your agents' instructions, your
skills, or the work your agents do in your own repositories. Those are yours.

One case is not settled yet, and we say so instead of guessing: a page built with
`polvo-site build` includes code from this repository (blocks and styles from `@polvo/ui`) and the
two fonts below. The project has not yet decided whether to add a licence exception for built
pages. Until it does, read the AGPL as applying to the kit code inside a built page.

## Contributions

Contributors keep the copyright in their work and sign the contributor licence agreement in
[CLA.md](../CLA.md). It gives the project a licence to the contribution, including the right to
license it under other terms. [CONTRIBUTING.md](../CONTRIBUTING.md) has the steps.

## Third-party software

Polvo depends on open-source packages, installed by pnpm. None of them is copied into this
repository, with one exception noted under "Vendored code". `pnpm-lock.yaml` pins the exact
versions.

The licences below were read from each package's own `package.json` in `node_modules` on
2026-11-10. To list every package again, including the ones these packages bring in:

```sh
pnpm licenses list          # everything
pnpm licenses list --prod   # without development tools
```

### The server

| Package | Licence |
| --- | --- |
| fastify, @fastify/multipart, @fastify/static, fastify-type-provider-zod | MIT |
| better-auth | MIT |
| drizzle-orm | Apache-2.0 |
| kysely | MIT |
| pg | MIT |
| sqlite-vec | MIT OR Apache-2.0 |
| pino | MIT |
| zod | MIT |

### The app, the landing page and the design kit

| Package | Licence |
| --- | --- |
| react, react-dom, react-router | MIT |
| @tanstack/react-query | MIT |
| @tiptap/core, @tiptap/react, @tiptap/starter-kit, @tiptap/markdown, @tiptap/pm | MIT |
| @xyflow/react | MIT |
| @phosphor-icons/react | MIT |
| react-markdown, remark-gfm, remark-math, remark-emoji, rehype-katex, rehype-highlight | MIT |
| katex | MIT |
| mermaid | MIT |
| leaflet | BSD-2-Clause |
| @elevenlabs/client (the call screen's connection to ElevenLabs; added 2026-11-27) | MIT |
| @fontsource-variable/figtree, @fontsource/dm-mono | OFL-1.1 |
| vite (also used by the site kit to build pages) | MIT |

### Development tools

| Package | Licence |
| --- | --- |
| typescript | Apache-2.0 |
| turbo, eslint, typescript-eslint, prettier, vitest, tsx | MIT |
| jsdom, @testing-library/react, @vitejs/plugin-react | MIT |

### Packages brought in by the ones above

Most are MIT or ISC. The ones that are not, as `pnpm licenses list --prod` reported them on the
same date:

| Licence | Packages |
| --- | --- |
| Apache-2.0 | chevrotain and the `@chevrotain/*` packages, `@opentelemetry/semantic-conventions`, expect-type, xml-name-validator, livekit-client (brought in by `@elevenlabs/client`; read from its `package.json` on 2026-11-27, its own dependencies not listed again) |
| BSD-2-Clause | entities, webidl-conversions |
| BSD-3-Clause | highlight.js and others |
| BlueOak-1.0.0 | glob, minimatch, minipass, lru-cache, jackspeak, path-scurry, `@isaacs/cliui`, package-json-from-dist |
| EPL-2.0 | elkjs (a layout engine mermaid can load) |
| MPL-2.0 or Apache-2.0 | dompurify |
| Unlicense | robust-predicates |
| Not stated in its `package.json` | khroma |

There is no `NOTICE` file in this repository because none is required: no dependency is copied
into it, and none of the Apache-2.0 packages above ships a `NOTICE` file of its own. Anyone who
distributes a built copy of Polvo (a bundle, an image) distributes these packages with it and
should keep their licence files.

## Fonts

| Font | Used for | Licence | Where it comes from |
| --- | --- | --- | --- |
| Figtree (variable) | words | SIL Open Font License 1.1 | the `@fontsource-variable/figtree` package |
| DM Mono (400, 500) | numbers and small labels | SIL Open Font License 1.1 | the `@fontsource/dm-mono` package |

Both are imported in `packages/ui/src/theme/base.css`. No font file is committed here. A build of
the app, the landing page, or a page made with the site kit includes the font files.

## Icons

Every icon is from [Phosphor Icons](https://phosphoricons.com) through `@phosphor-icons/react`,
under the MIT licence. That includes the Slack, Google and GitHub marks on the landing page, which
are Phosphor's drawings. The names and logos themselves belong to their owners.

## Maps

The kit's `MapView` component uses Leaflet and, by default, map tiles from OpenStreetMap. The map
data is © OpenStreetMap contributors, and the component prints that credit on the map.

## Vendored code

`packages/ui/src/components/Polvera/vendor/polvera.js` is a copy of an older character engine from
another repository of the same maintainers (`vendor/polvera.d.ts` records the commit and hash). It
is kept for older imports and is not used by new screens. The `dither` character style and its
mesh tools (`packages/character/src/dither/`, `packages/character/tools/`) were ported from the
maintainers' own prototype; the mesh itself is under [3D assets](#3d-assets).

To confirm before the first public release: that this file is published under this repository's
licence, or that it is removed.

## The Polvo character

The octopus is drawn by code in `packages/ui` (`PolvoCharacter`), which is under the AGPL like the
rest. [docs/assets/polvo.svg](assets/polvo.svg) is one frame of it.

## 3D assets

`packages/character/assets/dither-mesh.json` is the head and bust the `dither` character style
draws (the style named _Portrait_ in the agent editor). It is derived from the MakeHuman base mesh
`hm08` and its modelling and expression targets, released under CC0 1.0 (public domain, no credit
required; the credit is given anyway, in `packages/character/assets/README.md`).
`packages/character/tools/build_mesh.py` rebuilds it from those MakeHuman sources, which are not in
the repository (`packages/character/tools/README.md` says where they come from). The hair, beard,
glasses and clothes are built from code in `packages/character/src/dither/`, under the AGPL like
the rest. The style draws with the browser's own WebGL: no 3D library is used.
