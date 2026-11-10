# Pages: `/pages` and `/pages/:pageName`

## Who is here and why

The owner, after asking an agent for a small site in a chat. They come to look at it and decide:
is this live, and where? They are not editing anything here (the page is the agent's work), and
they never start a page here (agents do that, in a chat).

**One primary action each.** List: none (no "new page"; the empty state sends them to a chat).
Page: the one button that fits the state, always a version: _Publish version 3_. When the page
is live and current there is none, because there is nothing to do.

## What they see first

- **List:** two quiet groups, _Live now_ and _Not live_ (_Not published_ when nothing is live).
  A row is the agent that made the page (a globe when we don't know who), the page's name, a state
  word (_Live_, _Not published yet_, _Taken down_) with one extra phrase when it matters (_Version 3
  is waiting_; _Waiting for your OK_ on lime, and the agent needs you), the address for live pages,
  and who made it and when it last changed.
- **Page, top to bottom:** the state in words and the one button; the page itself in a frame;
  the versions as a timeline; "more" in the bar.

## The look: direction A

Printed on the page (`packages/ui/DESIGN-A.md`): no tiles, no tinted boxes.

- **The state is words on the page with the maker beside them**: the agent that made the page, 72 px.
  It is `done` when the page has just gone live and `needs-you` when a publish waits; otherwise at
  rest. A solid ink dot is live, a ring is not; the word says which.
- **The address is printed** in mono, with _Copy address_ and _Open_ beside it.
- **Two things are framed, and nothing else.** The preview is the one object on the page: the device,
  with a hairline. The publish question is the consent card.
- **Consent has no character.** "Waiting for your OK to publish version 3" is `Card
  variant="consent"` (the ink edge, _Review_ in ink, _Not now_); the publish sheet lists what will
  happen as ruled facts. Neither carries an agent or an expression. _Publish version N_ is ink too:
  it is the button that lets something out.
- Lime only says "your turn". Asking an agent for something is sky (_Ask X to make one_).

## Layouts considered

1. **Preview tiles in a grid** (a thumbnail per page). Rejected: the server has no thumbnails, so
   every tile would be a live iframe or a drawing that is not the page; two columns at 360 px are
   150 px wide, too small to read a name and a state; and a thumbnail does not answer "is it live".
2. **Rows grouped by state.** Chosen. Scanning a column of names with the word _Live_ beside
   them answers the question faster than any picture, a row is one 44 px+ target, it matches the
   other lists, and it grows (a lot of pages) without changing shape.
3. **Page: preview first, state in a toolbar over it.** Rejected: the preview is a picture of the
   page, the state is the answer; on a phone the preview is 500 px tall and would push the answer
   off screen.
4. **Page: state, then preview, then versions.** Chosen. The state block holds the address (copy,
   open), the button, "Ask X for changes" and "Take it down". The preview follows because "what
   will people see" is the next question. Versions last: they are history.

## What is under "more"

The "..." in the bar: _Ask X for changes_ (also in the state block), _Take it down_ (also there),
and _Delete page_ (only here, quiet, asks first and says what is lost). Nothing is labelled
Advanced: there is nothing a newcomer must skip.

## Publishing asks, right there

Publishing changes what other people can open, so it is an approval, as everywhere in polvo.
The owner's tap on _Publish version 3_ asks the server to raise the approval (the real API answers
`202 needs_approval`), and a sheet opens that shows **the server's own words** for it: the
sentence, the page, the address, the version it replaces, the size, who can see it. _Publish_
approves it and finishes the publish; _Decide later_ leaves the question open, and the page then says
_Waiting for your OK to publish version 3_ with _Review_ and _Not now_ (which says no, as it does
in a chat). A publish an agent asked
for (or one the owner left open) looks exactly the same. A no is remembered for three days
(_You said no to version 2_). Going back to an older version is the same flow, worded as such
(_Go back to version 1_), because the server calls it a publish of an older version.

## Every state

| State | What shows |
| --- | --- |
| No pages | Empty state: "Agents make pages, in a chat." With the page skill on an agent: _Ask X to make one_ (opens X's chat with a starter in the box). Without: _Give an agent the page skill_ (the skill), else _Find a page skill_ (the marketplace) |
| Never published | "Not published yet", "Only you can see this page", _Publish version N_ |
| Live and current | "Live at <address>", Copy address, Open, "Take it down"; no main button |
| Live, newer waiting | As above, plus "Version 3 is newer, and only you can see it" and _Publish version 3_ |
| Publish waiting for OK | The consent card with Review and Not now; the main button gives way to it, and the maker shows it needs you |
| Publish declined | A quiet note: "You said no to version 2" |
| Taken down | "Taken down. The old address doesn't work any more. Nothing was deleted." |
| Preview link ended | Nothing to see: the link is renewed a minute before it ends, and when the tab wakes up after it did. The frame reloads once |
| A version with warnings | Each note under its version, in words ("One picture has no description, so...") |
| The agent's build was refused | A banner above the preview, "The agent's last build had problems", each problem in words, "Nothing from it was saved", and _Ask X to fix it_ |
| Loading / error | Skeleton rows; a banner with Try again |
| Gone | "This page is gone" (also for another space's page: pages are invisible across spaces) |
| 360 px | One column; the version button goes full width under its text; the frame scales down to fit (the phone view is 390 px laid out, the desktop view is 1100 px laid out, both scaled, so what is shown is what that width would show) |
| Wide desktop | The 960 px column; the desktop frame is scaled to about 0.85 |

## Reaching each state by hand (mock)

| Page (polvera space) | State |
| --- | --- |
| How a model reads a prompt | live, version 3 waiting, warnings on 3 and 1 |
| Reading list, week 12 | live and current; go back to version 1 |
| Attention, in one picture | never published; the agent's last build was refused |
| Welcome to the newsletter | never published; publish waiting for your OK |
| About polvera | never published; you said no to version 2; warnings on 2 |
| Spring zine sale | taken down |
| (CACI space) | no pages |

A preview link in the mock lasts three minutes (the real one, seven days), so staying on a page
for two minutes shows the renewal.

## Words

Checked against the glossary in `ux.md`: _version_ (never "deploy" or "build" for the owner; the
code says deployment, the screen says version), _publish_, _take it down_, _address_, _live_,
"the agent's build had problems" (never 422, a rule name or a file path above the fold). Warnings
are rewritten from the server's developer wording to plain sentences (`plainWarning`,
`plainIssue`). No exclamation marks.

## The small moment

When a version goes live the status dot rings and the agent that made it shows done for the rest
of the visit. It moves only because something just happened, and not at all under reduced motion.

## Not here

Editing the page (the agent does it, so _Ask X for changes_ opens its chat with the start of a
message), a domain or any address that is not the server's, anything that creates a page.
