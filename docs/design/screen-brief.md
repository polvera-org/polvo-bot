# Brief for every screen designer

You design and build one screen (or one small group of screens) of polvo-bot, and you give it your whole attention. Nicolas, the owner, asked for exactly this: one designer per screen, so that "each view (like agent creation / editing) get's some proper atention and is treated with care."

## What he said about the first version

- "The app in general has the correct features, the UX is still too complicated though and reads like a basic saas."
- "Details pages on plugins, agents and skills are very poorly designed."
- "things need to be more rounded and friendly overall, UX is a bit rough."
- "Make it very nice to use, simple and easy on the eyes."
- "make it simple for newbies and make it look like a chat app with automations."
- "surprise me in the UX."
- His reference is rakazo: "I really love that simple chat app oriented design. Looks like a super nice telegram."

He will test your screen himself, for real, at the end. It has to work, not only look right.

## Read first

1. `AGENTS.md` and `docs/plans/polvo-bot.direction.md` (section 4 holds rules that bind you).
2. `docs/design/ux.md`, all of it. It is the law for navigation, screen grammar, building blocks, words and file ownership. Your row in its section 7 says what your screen must do and must not do.
3. `packages/ui/src/theme/README.md` (surface ladder, radius, elevation) and the `USAGE.md` of each kit component you use.
4. `apps/web/src/mock/README.md`, including "Who owns which file".
5. The requirement ids for your domain in `docs/plans/polvo-bot.requirements.md`, and, so that your mock data looks like what the real API will send: your domain's routes in `docs/plans/polvo-bot.architecture.md` section 12.2 and the items about your domain in its section 17.

## How to work

1. **Think before building.** Write `DESIGN.md` in your folder (one page): who is on this screen and what they came to do; the one primary action; what they see first; what is tucked under "Advanced" and why; every state (first use and empty, loading, error, normal, a lot of content, a phone at 360 px, a wide desktop); the words used, checked against the glossary in `ux.md`. Consider at least two layouts and say in two lines why you chose yours.
2. **Build it** with the kit and the building blocks in `ux.md` section 6. Everything on the screen works against the mock: creating, editing, deleting, switching, saving. No dead buttons, no "coming soon".
3. **Make the data real enough.** Extend only the four files of the domain your step owns (shared contract, API client, mock handlers, fixtures). Fixtures read like a real small company's setup, not lorem ipsum. If you only read another domain, use its hooks and leave its files alone.
4. **Test it.** Rendering in each state, the main interaction end to end against the mock, validation, and keyboard reachability of the primary action.
5. **Critique your own work** against the checklist below, fix what fails, then write your report.

## The bar

- One obvious primary action per screen. Secondary actions are quieter. Destructive actions ask first and say what will be lost.
- Plain words. No "harness", "session", "segment", "node", "edge", "DTO" or "deploy" in the interface unless `ux.md` allows it, and then with a human gloss.
- Good defaults everywhere, so the shortest path through any form is a name and a sentence. Advanced options are disclosed, never in the way.
- Forms: labels above fields, help text only where it prevents a mistake, validation next to the field in words that say what to do, a clear save with feedback, and a guard against losing unsaved work.
- Empty states teach: one line on what this is, one line on why you would want it, one button.
- Lists are lists, not tables. Skeletons while loading, not spinners in the middle of the page. Updates feel instant (optimistic) and recover gracefully on failure.
- Friendly shape: rounded, roomy, calm. Use the tokens; never a fixed colour, radius or shadow. Touch targets at least 44 px.
- Works in light and dark, at 360 px, at tablet and at desktop widths. Check each `:hover` against the active or selected state of the same element.
- One small moment of delight that fits the screen (an avatar that reacts, a satisfying confirmation, a thoughtful empty state). No gimmicks, nothing that slows a repeat user.
- Agents are octopuses with presence: use `AgentAvatar` with the right `state` wherever an agent appears.

## What you own, and what you do not

- You own the route folder named for your step and your domain's four data files. Nothing else.
- Never edit `router.tsx`, `layout/*`, `apps/web/src/components/*`, `packages/ui/**`, or another step's folder. If you need a shared piece that does not exist, build it inside your own folder and name it in your report; a later pass moves shared pieces into the kit.
- Screens get data only through `apps/web/src/api/*`. Never import from `src/mock`.
- No new dependencies. `@xyflow/react`, tiptap and Phosphor icons (through the kit's `Icon`) are already installed.

## Report

Short: the design in five lines (what the owner sees and does), the choices you made and what you rejected, what is under "Advanced", contract fields and mock routes you added, pieces that should move to the kit, what you verified, and what nobody has seen in a browser (which is everything visual: say so plainly).
