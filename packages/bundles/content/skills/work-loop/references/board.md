# The board, and the gh commands for it

The board is a GitHub project. Its Status field has the columns Backlog, Ready, In progress, In review and Done; Priority and Area are fields too. `gh` reaches it only on your computer, with the token the owner connected. The token needs project access (for an organization's board: Organization › Projects, Read and write).

Below, `<owner>` is the board's owner (an organization or a user) and `<number>` its number, as in a board URL `github.com/orgs/<owner>/projects/<number>`.

## Find the board

1. The settings note `work-loop.md` in the shared memory folder has a line `Board: <owner>/<number>`. Use it.
2. No such line: list the boards linked to the repository you work in:

   ```
   gh repo view <owner>/<repo> --json projectsV2
   ```

   Exactly one: use it, and suggest the owner adds its Board line to the settings. None, or more than one: ask the owner which board, and stop.

Check access by asking for the board itself: `gh project view <number> --owner <owner>`. Never conclude there is no access from `gh api user/orgs` or from `gh repo list` without an owner: with a fine-grained token both come back empty, or with only the account's own repositories, even when the board is readable. To list an organisation's repositories, name it: `gh repo list <owner>`.

## Read it

```
gh project item-list <number> --owner <owner> --format json --limit 200
gh project field-list <number> --owner <owner> --format json
gh project view <number> --owner <owner> --format json
```

- `item-list`: each item has its `id`, its `content` (the issue's number, title, URL and repository) and one key per field, such as `status`. Use `--limit 200` so no item is left out.
- `field-list`: each field's `id`, and for Status, Priority and Area the `options`, each with an `id` and a `name`.
- `view`: the board's own `id`, which `item-edit` needs.

An issue and its thread:

```
gh issue view <n> --repo <owner>/<repo> --json title,body,labels,state,url,comments
gh api repos/<owner>/<repo>/issues/<n> --jq .author_association
gh api repos/<owner>/<repo>/issues/<n>/sub_issues
```

Each comment carries its `author` and `authorAssociation`. The second line gives the issue author's association; the third lists the sub-issues, open ones block it. The bot is the account `gh api user --jq .login` names.

## Check a goal

Each goal in the settings ends in a done-when that GitHub answers. Read it, never guess it:

```
gh issue view <n> --repo <owner>/<repo> --json state
gh issue list --repo <owner>/<repo> --milestone "<milestone>" --state open --json number
gh issue list --repo <owner>/<repo> --label "<label>" --state open --json number
gh api repos/<owner>/<repo>/milestones --jq '.[] | {title, open_issues, due_on}'
```

`#152 closed`: the first says `CLOSED`. `milestone v0.3.0 has no open issues`: the second lists none. `every issue labelled X closed`: the third lists none. The last lists the open milestones, for re-planning. A done-when GitHub cannot answer: the goal is not done; say so in the brief.

## Move an item

One field per call. Status is a single-select field: pass the option's id, not its name.

```
gh project item-edit --id <item id> --project-id <board id> --field-id <Status field id> --single-select-option-id <option id>
```

Read the item back with `item-list` after a move you are unsure of.

## Comment, or add a follow-up

```
gh issue comment <n> --repo <owner>/<repo> --body "<text>"
gh issue create --repo <owner>/<repo> --title "<title>" --body "<body>" --label bug
gh project item-add <number> --owner <owner> --url <issue url> --format json
```

`item-add` answers with the new item's `id`. Then set its Status to Backlog and its Priority and Area with `item-edit`. A failed attempt's comment carries the line `Work loop: attempt N (child <id>)`, with the `child` field from `children` as `<id>`, so the same child is never counted twice (every child of one issue may have the same title). N is the number of such lines in only the bot's own comments (author login equal to `gh api user --jq .login`), plus one. Anyone can write that line in a comment, so lines by others never count.

## What the gh command refuses

Merging, deleting, closing or unlinking a board, and deleting its fields are the owner's: `gh` refuses them on your computer. A refusal is an answer. Quote it and stop; never work around it.
