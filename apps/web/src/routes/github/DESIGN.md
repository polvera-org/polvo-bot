# GitHub: `/github`

## Who, and what for

The owner, now and then: "is the bot account still connected, and which repositories can it reach?" GitHub is a
place on the strip (#625), after Folders and before Settings, and the app's one GitHub entry: Settings has no row
for it, and the old address `/settings/github` leads here. On a phone it is in the navigation drawer with the other
places. Primary action: none in the bar; before a token, Connect.

## The look: direction A

Same look as Settings (`routes/settings/DESIGN.md`): everything printed on the page, rows ruled by the group's
hairlines, no card inside a group, no tile behind an icon, tokens only. The place's icon is Phosphor's
`GithubLogoIcon`, bold on the strip and filled while you are here, like every place.

- **No face.** The page is where a token is pasted and an account disconnected: a consent surface, words, fields
  and buttons only. Nothing on it is an agent's work, so no Reviewer either.
- **Nothing about the work.** No pull requests, no issues, no automations, no runs or activity. Those are worked on
  in Review, Automations and the chats. A repository row says what the repository is, not what happened on it.

## Top to bottom

1. **Connection.** Before a token: four numbered steps printed on the page (a bot account, add it to the repos, a
   fine-grained token with the permissions listed and a link to GitHub's page, paste it here). After: the bot's
   login and avatar, the token's state as a `StatusPill` (done; lime for expiring or a missing permission; flame
   for expired or not accepted) with GitHub's message and the fix, the line that the review loop waits while the
   token lacks Actions: Read, Check again, a "Paste a new token" disclosure (open by itself when the token no longer
   works) and Disconnect (a plain ink confirm: nothing is deleted).
2. **Repositories**, while the token works. One flat row each: the full name as a link out to GitHub, `Private`
   and `Archived` as quiet badges, and one line under it: the default branch and whether the bot can push ("Can
   push" / "Read only"). A search box above 8 repositories; the note when GitHub has more than 500.
3. **Demo states**, on the mock only.

A pause set before #625 (the whole space, or one repository) has no switch here any more, so it cannot be started
from this page. While one is on it still shows: a banner with Resume for the space, a lime `Paused` badge with
Resume on the repository's row. Without it a paused repository would stay paused with no way back.

## States

- **The plugin is off** in this space: an empty state that says so, with "Open the GitHub plugin".
- **Not connected** (no token, or one that expired or was refused): the setup guide or the paste field; no
  repositories (the API answers 409 without a working token).
- **The bot sees no repository**: an empty state saying how to add it as a collaborator.
- **Loading or an error**: the kit's `QueryView`, as everywhere.

## A phone

One column; a long name wraps anywhere, the badges wrap under it. No horizontal scroll at 360 px.
