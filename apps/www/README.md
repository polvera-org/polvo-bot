# @polvo/www

The Polvo landing page (Vite + React 19). Depends on `@polvo/ui` and serves on port `4400` in
development (`pnpm dev:stack` starts it alongside the app unless port 4400 is already taken).

## Look

The page has no palette of its own: it reads the same `@polvo/ui` tokens as the app (neutral paper,
Inter and Inter Tight, DM Mono labels, 9px buttons, 12px cards, 1px edges). Its design reference is
[docs/landing-design-system.html](../../docs/landing-design-system.html), which the app follows too;
the app drops the page's frame shadow. `styles/home.css` holds only the page's layout.

## Layout

Everything is under `src/`. `main.tsx` mounts `App.tsx`, which sets up the providers and lists the
page's sections in order.

| Where        | What lives there                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `legal/`     | The legal pages at `/terms` and `/privacy`: their names and paths (`pages.ts`) and their text (`docs.ts`, read from `docs/legal/*.md`, the owner-approved wording: edit it there). `page/LegalPage.tsx` sets it with the kit's `Markdown`; `prerender.tsx` renders it for the build |
| `waitlist/`  | The waitlist form at `/waitlist`: its definition (`form.json`, a copy of the forms server's canonical `forms/waitlist.json`), the rules read from it (`form.ts`), the forms server client (`client.ts`), what is captured without asking (`capture.ts`) and `Wizard.tsx` |
| `content.ts` | Every word on the page, in one place, so wording can be reviewed together                                                                                     |
| `cast.ts`    | The bundled agent cast shown on the page (checked against `packages/bundles/content/agents` by `test/cast.test.ts`)                                           |
| `page/`      | The page itself: `TopBar.tsx`, `Hero.tsx`, `Footer.tsx`, the other sections in `sections.tsx`, the parts sections share in `parts.tsx`, and `ThemeToggle.tsx` |
| `demo/`      | The simulated app below the board: `AppDemo.tsx`, its frame in `shell.tsx`, `TeamChart.tsx` with `team-model.ts`, and what each step shows in `view.ts`           |
| `scenes/`    | The app drawn elsewhere on the page: `PhoneDemo.tsx` with `phone-view.ts`, and the still screens in `stills.tsx`                                              |
| `screen/`    | What every drawn screen shares: `parts.tsx`, `Beats.tsx`, `types.ts`                                                                                          |
| `diagrams/`  | `WorkBoard.tsx` shows the release board and its approval step                                                                                                            |
| `market/`    | `Market.tsx`, the list of connections                                                                                                                         |
| `lib/`       | Helpers with no page in them: the script engine (`script.ts`), `hooks.ts`, `theme.ts`, `icons.tsx`, `geometry.ts`                                             |
| `styles/`    | The page's styles, one file per concern, `@polvo/ui` tokens only. `index.css` imports them in cascade order                                                   |

`main.tsx` renders `page/WaitlistPage.tsx` instead of `App.tsx` when the path is `/waitlist`. The
build has four pages: `index.html`, `waitlist.html`, `terms.html` and `privacy.html`, the same app
with each page's own title, description and canonical. The host has to serve `<name>.html` for
`/<name>` (the dev server and `vite preview` do), so link previews and search see the right page.

Every character on the site is drawn as in the app, in the `silhouette` style
(`@polvo/character`), from the seed its agent is saved with (`src/cast.ts`): Ori, the main agent,
is Polvo's lagoon octopus, the same drawing as the favicon; `src/Character.tsx` draws one with an
octopus-engine expression name. `/waitlist?characters` adds a gallery under the form
(`page/CharacterGallery.tsx`): the team live (they notice the pointer), each shape, every shape in
every colour, and agents picked only by name. Nothing links to it; it is for review.

`/terms` and `/privacy` are rendered at build time: the `polvo-www:legal` plugin in
`vite.config.ts` renders `prerender.tsx` into the `<!--legal-page-->` slot of `terms.html` and
`privacy.html` (the dev server does the same on each request), so the pages read without
JavaScript. In the browser `main.tsx` hydrates them; the theme toggle appears only after
hydration, because only the browser knows the saved theme.

`visit.ts` sends one anonymous visit count per page load (`POST <VITE_FORMS_API>/v/hit`, a
`sendBeacon` of JSON as text: the page, the timezone, the linking domain, the `utm_source`,
`utm_medium` and `utm_campaign` tags and the landing button). No cookies, storage or IDs; nothing
from a development build or a local server.

The waitlist sends each step to `VITE_FORMS_API` (default `https://api.polvo.work`), `POST /f/waitlist` then `POST /f/waitlist/s/<token>`; the contract is at
the top of `waitlist/client.ts`.

### Who imports whom

`lib`, `legal`, `waitlist` ← `screen` ← `demo`, `scenes`, `diagrams`, `market` ← `page` ← `App`. A folder imports only
from folders to its left. `demo`, `scenes`, `diagrams` and `market` never import each other.
`content.ts` and `cast.ts` may be imported from anywhere. This is a convention: no check enforces
it.

### Where a new thing goes

- **A section**: `page/sections.tsx`, its words in `content.ts`, and a line in `App.tsx`.
- **A drawn screen**: `scenes/`.
- **A part two screens share**: `screen/`.
- **A style rule**: the `styles/` file of its concern. Add to that file and reorder nothing: a
  later file may override an earlier one, so the order of rules across files is part of the
  styles. `last.css` holds the motion-off and small-screen overrides and must load last.
- **A test**: `test/<subject>.test.ts(x)`, moved or renamed in the commit that moves its subject.

## Commands

```sh
pnpm --filter @polvo/www dev        # http://localhost:4400
pnpm --filter @polvo/www build
pnpm --filter @polvo/www typecheck
pnpm --filter @polvo/www lint
pnpm --filter @polvo/www test
```
