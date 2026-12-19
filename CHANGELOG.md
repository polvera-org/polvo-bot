# Changelog

## 0.5.5 (2026-12-19)

Multiplexing: the chat becomes a workspace. Up to eight chats and files sit side by side in one
tab, opened by split buttons, right-click menus, the keyboard, or dragging a tab onto a pane edge
or a pane's header onto another pane; a group keeps its layout drawn small in the tab strip, an
in-place name, and tabs that follow you to your other devices. Your files are now the Workspace's
right sidebar (Folders is off the left strip), an Open-anything search (Ctrl/Cmd+K) and the **+**
menu open anything anywhere, agents send and receive files as chat attachments of up to 50 MB, and
a phone shows a group two panes at a time. Folders previews web pages and PDFs, agents can reach
the machines you list through the egress proxy, and Settings grew a wide layout with Plugins
holding the AI connection page.

Upgrading from 0.5.4 works from Settings › Updates or with `sudo polvo upgrade` once this release
is published. Behind nginx, raise `client_max_body_size` to `51m` for the new 50 MB attachments
(see the install guide). Old `/folders` and `/tabs/<id>/files` links open Files on the Workspace.
Nothing is removed on upgrade.

### Agents

- **A call with an approval waiting keeps the page and the transcript readable.** On a phone the
  approval is compact: what it asks, its summary and its buttons are always whole, and the To and
  Subject rows and the deadline open under a new **Details** button (open from the start when
  the summary does not say everything the facts do, such as a tool's input). The card in front gives way to
  its title row first, the transcript keeps about 100 px, and on a phone on its side the approval
  takes the screen. On a wide screen it sits under the card in front and the transcript has the side
  column (#89).
- **Skill and prompt proposals are easier to read in the Review queue.** A proposed change to a
  skill's text or an agent's system prompt now shows each change with five unchanged lines around
  it, instead of the whole text. Each folded stretch has a button that says how many lines it hides
  and shows them. Formatted puts the text before and after the change side by side, as it reads
  with its headings and lists; Line changes is one click back, with every space and Markdown mark
  (#564).
- **Folders previews web pages and PDFs.** An `.html` file opens on a Preview that runs its page,
  scripts included, with Source one click away. The page runs sealed off from Polvo: it cannot read
  your session, call Polvo, reach the internet, open windows or leave its frame, even when its
  address is opened in a tab of its own, so a page that loads a script from the web shows without
  it. A PDF opens in the browser's own viewer inside the file's tab; a browser that cannot show one
  there, such as Chrome on Android, offers Open and Download. Markdown and pictures show as before
  (#716).
- **The chat's header keeps its status word readable on a phone.** The word under the agent's name
  ("Working", "Needs your OK") was cut off mid-letter at 390 px wide. It now ends in an ellipsis
  when it cannot fit, and the header has more room for it: tighter spacing around the name, and the
  open-chats count no longer widens its button. Under 400 px the typing dots next to it step aside.
  On the narrowest phones a long state word can still end in an ellipsis (#726).
- **A No fluff skill in the Market.** It keeps an agent's replies, reports and handoffs short,
  plain and exact: the answer first, no warm-up, recap or hedging, and code, paths and numbers
  copied as they are. Security warnings and confirmations before an action that cannot be undone
  stay in full sentences. Ayan has it by default (an installed Ayan is offered the update); add it
  to any other agent you want to answer this way (#755).
- **crabagent runs Sandcrab 0.5.1 and can use OpenCode Go.** The plugin page installs `crab` 0.5.1,
  Sandcrab's renamed agent; the plugin and its settings keep the name crabagent. OpenCode Go, the
  OpenCode subscription, is a new model provider with its own key and kimi-k3.1-pro as its default
  model. The old OpenCode option is now "OpenCode Console". Add model now suggests the chosen
  provider's own models, with their prices where the provider gives them: OpenRouter, OpenCode Go,
  OpenCode Console, SubQ, and OpenAI once its key is saved. After the update, install crabagent
  again from its plugin page; a custom binary path must point at `crab` 0.5.1 (#766).
- **Pixel and the bundled skills hand you files as chat attachments.** Pixel sends each mockup or
  specimen to the chat when it is ready and again after every change, so you open it from the chat
  instead of looking for a folder. Catch-ups point to the attachment where they used to point to the
  preview card, which left with pages. Update Pixel, Direct the design and Catch me up from the
  Market to get the new text (#717).

### Chat

- **A lead's helpers now live in the chat's status line.** The separate helpers row above the
  message box is gone. When a chat has open helpers, the line under the box says how many there are
  and what matters most ("3 helpers · 1 waiting for you"). Clicking it opens the same rows and
  actions: Stop, Merge, Open, the report and pull request links, and Close. They show in a popover
  on a wide screen and a sheet on a phone. On a phone or in a narrow pane the line shows the count
  only (#62).
- **The chat's program picker wraps instead of hiding programs.** With many programs switched on, the
  last ones were cut off behind a hidden sideways scroll; every option now shows on its own line of
  the wrapped track, and the arrow keys still move between them (#479).
- **Drag a tab onto a pane to split there, or a pane's header onto another pane to move or swap
  it.** Hold a tab and drop it on a pane's left, right, top or bottom edge: the pane splits there
  and the tab's content fills the new half. Drag a pane by its header: an edge moves it beside the
  pane you drop on, the middle swaps the two, and the group keeps its name. A lit half (or "Swap")
  shows what the drop will do. A group cannot go into a group, and a ninth pane is refused, each
  with its reason; letting go over no pane does nothing. Dragging works on a desktop-width window
  (#496).
- **Open a file's change beside the chat.** An edited file in a chat has an "Open beside" button: the
  chat's change to that file opens to the right of the chat, with line numbers and colour, and has an
  address of its own that reloads. A private file shows no lines. On a phone it opens as a tab
  (#496).
- **Open things from the top bar, the empty pane and the search sheet.** **+** now lists the agents
  for a new chat and, under **Open a file**, your folders one level at a time with a back arrow: a
  click on a file opens it in a new tab, and two small buttons split it right or below the pane on
  screen. An empty pane has **Or browse your files**, which shows the Folders sidebar beside it so a
  file you pick fills that pane. The new search button in the top bar (and Ctrl/Cmd+K) opens the
  jump sheet, where Enter opens a chat in a new tab, Ctrl/Cmd+Enter splits right and Shift+Enter
  splits below; a chat already open says so. A phone opens plain tabs only. An empty pane in
  another tab is never filled by any of them (#496).
- **A phone shows a group two panes at a time.** The header of a chat or file now holds the open
  tabs as a strip that scrolls sideways (a group is one tab, its glyph showing the pair on screen).
  A group shows an upper and a lower pane, each with its header and its Full height and Close
  buttons; with more than two panes they go in pairs, a second row of tabs under the header (names
  for one or two pairs, faces from three). Tap a pair, or swipe sideways across that row or a pane
  header, for the next or previous; after the last comes the first. An odd pane has the full height,
  and so does the half whose message box you are typing in. A phone never splits: it only moves the
  focus and closes panes. A tablet shows the same pairs side by side (#496).
- **Right-click menus for tabs and panes, and renaming a group in place.** A tab's menu closes it
  or all the others, splits it right or below, and for a group renames it or ungroups it into one
  tab per pane. A pane's menu does the same for that pane, and adds Copy when text is selected. Press
  F2 or double-click a group's tab to rename it where it is: Enter keeps the name, Escape cancels,
  and an empty name goes back to the automatic one. The browser's own menu stays in the message box,
  in text fields, and on links, pictures, videos and embedded pages (#496).
- **Put up to eight chats and files side by side in one tab.** Split right or Split below, in the top
  bar or in a pane's header, adds an empty pane: pick someone from "Who do you need?" and their chat
  opens there, or open any chat or file while the empty pane is active. A tab with more than one pane
  is a group: the strip shows its layout drawn small, its name, how many panes it holds and the state
  that needs you most. Click a pane to work in it; drag a border to resize; Zoom shows one pane alone
  until Show all. Closing a pane never stops its agent, and a pane with unsaved text asks first. A
  split that would leave a pane too small to read is refused with the reason. On a phone a group
  shows its active pane for now (#629).
- **Your open tabs follow you to your other devices.** The tabs you keep open in a space are saved on
  the server for you, and another browser or device shows the same tabs within about 20 seconds. The
  tabs this browser already had open come along the first time, when no other device has saved tabs
  yet; otherwise you get the saved ones, and a note says how many of this browser's tabs were not
  carried over. When two devices change their tabs at the same moment, the later change wins.
  Offline, the tabs keep working and are saved once the server answers again (#630).
- **Open a file or an agent in a new tab or beside what you are looking at.** A file's "⋯" menu in
  Folders (a right click opens it too) and a right click on an agent in the chat list now offer Open
  in new tab, Split right and Split below. A split puts it next to the pane you are on, or, from
  Folders with no file open, next to the tab you were on last: a file with its text highlighted as in
  the file view, an agent as its main chat, which stays open wherever else it is. Not on a phone,
  which does not split (#631).
- **A compaction whose size nobody measured says so.** The divider drew the one count it had as if
  it were the whole story, or no line at all. It now reads "136,307 tokens → size unknown",
  "Size unknown → 28,400 tokens" or "Size unknown" when a side, or both, were never reported (#632).
- **A child's note shows where the child is now, not only where it was.** The "From the children"
  card kept a "Failed" pill after the lead restarted that child and it went back to work. While the
  child is still open, its row reads the state the chat already polls for (working, queued with its
  place, or what it waits on); once the child is closed, the recorded state stands. The report under
  it is unchanged: it is what the lead read (#663).
- **A run that has not answered yet shows typing dots and a thinking phrase.** While an agent works
  on your message and nothing has come back, the turn's foot shows three dots and one short phrase
  ("Working out the first step.", "Reading the request."), picked once per turn and kept for it. The
  first words, tool row or question replace it with what the run is doing. A screen reader hears the
  same "Thinking…" as before, once (#712).
- **Agents can send you files in the chat.** An agent sends up to ten files at once, of up to 50 MB
  each, from its working folder, its extra folders, its memory or the space's shared folder. Each
  appears as a row on one card in the chat it works in. Open a row to read the file in Folders, where
  a page or a PDF gets the same preview as any other file, or use its download icon to save it without leaving the chat. The chat keeps its own copy, so a file
  stays there after the folder changes, after Discard, and until the chat is deleted. Secret files
  such as keys, credentials and `.env` are never sent (#717).
- **Attach any file to a message, up to 50 MB.** The composer's attach button and paste now take
  files of any type, including ones with no extension, up to four per message and 50 MB each. A
  picture still shows in the message; any other file shows as a row that opens it in Folders or
  downloads it. The agent gets the original bytes in its working folder, by path, even when its model
  cannot read the format itself. The chat keeps its own copy of every file you attach, so it stays
  after Discard and until the chat is deleted. Behind nginx, raise `client_max_body_size` to `51m`
  (see the install guide) (#718).
- **The chat's header shows more of the agent's name on the narrowest phones.** Under 400 px wide
  the name had room for a letter or two beside the header's buttons. There the agent's picture now
  steps aside, so at 360 px the name shows several letters before an ellipsis ("Researc…" rather
  than "Re…"). The line under the header still says what the agent is doing (#730).
- **Footnote links stay inside their own message.** Two texts on one page with footnotes shared
  the same link targets, so a footnote link could jump to the other text. Each rendered text now
  keeps its footnotes and back links to itself (#733).
- **Several chats with one agent side by side.** Choosing an agent in an empty pane now shows that
  agent's chats that are not open in the group yet, and a box for a new one: a chat starts only when
  its first message is sent, and a message that fails to send leaves no empty chat behind. A chat can
  be open in more than one group (once in each); its address then names the pane, so links, Back and
  switching tabs land on the right one (#799).
- **Tabs and panes from the keyboard.** With the caret in the message box: Alt+arrows (or Alt+H/J/K/L)
  focus the pane that way and Alt+Shift+arrows swap it with its neighbour; Alt+\ splits right and
  Alt+- below (desktop only); Alt+F zooms a pane (Escape leaves the zoom); Alt+R renames a group;
  Alt+W closes the active pane, or the tab when it has one; Alt+1 to Alt+9 go to that tab. The keys
  do nothing with a menu or dialog open, and a phone has none (#808).
- **Files is now the Workspace's right sidebar, and Folders is off the left strip.** On a wide
  screen the Workspace (the place formerly called Chats) shows your agents on the left and your files
  on the right, open until you close it with the Files button in the top bar, and each side can be
  dragged to the width you like. On a tablet or phone Files slides in from the right edge, from the
  Files buttons or a swipe, and closes when you pick a file. The `+` menu now ends with "Or browse
  your files" instead of a folder list, and old `/folders` and `/tabs/<id>/files` links open Files
  on the Workspace (#823).
- **Drag an agent or a file from the sidebars onto a pane.** On a wide screen, hold an agent (or one
  of its chats under it) in the left list, or a file in the Files list on the right, and drop it on
  the stage: an edge of a pane splits there, an empty pane is filled, the middle of a pane in a
  group replaces it (asking first if it has unsaved text), and on the empty Workspace it opens as a
  new tab. The preview names what will happen: "Open here", "Replace" or "Open in new tab". The
  middle of a single-pane tab does nothing. Files are never reordered, and the agents' list still
  reorders when you drop inside it. Splitting a pane that holds unsaved text no longer asks "Leave
  without saving?" (#824).

### Setup and settings

- **Settings uses a big screen, and the AI connection page is now part of Plugins.** Every page
  of Settings, from Agents and Skills to Plugins, widens with the window like the chat does (up to
  1100 px), while form fields keep a comfortable width. Plugins lists the harnesses your agents
  think with (Claude Code, Codex, Cursor, Antigravity, crabagent, pi) first, with Check again,
  then the other plugins; an old link to the AI connection page opens Plugins. Settings now lists
  Connections first, and Basics is called System.

### Look

- **Code in chat messages takes new, easier-to-read colours.** Fenced code blocks and the file viewer
  use a code palette that reads at 5.2:1 or better in light and dark, also on an added or removed
  line's tint, and a function's name now has its own colour. The diff view can now show line numbers,
  colour code and hold notes under a line; no screen uses these yet (#465).
- **The spinning ring around a working agent's picture is gone.** A working agent still shows its
  working face, with its eyes on the work, and every other sign of what an agent is doing (its badges,
  the thinking dots and its own expressions) is unchanged (#738).

### Review loop

- **The Review page's streak and matrix are the same on every device, and every decision is kept.**
  Decisions taken on the Review page are saved in the space's database instead of the browser,
  with what you pressed and the entry as you saw it, and none is ever removed. A browser that kept
  its own log before sends it once on its next visit, so no earlier day is lost and none is counted
  twice.
  The note you write with a decision (a send back, a request for changes, a GitHub answer) is kept,
  and so is the option you pick when you answer a question from GitHub (#754).

### Security

- **Runs can reach machines you name, on your own network and on other ports.** List them in
  `polvo.env` as `POLVO_EGRESS_TRUSTED_HOSTS=10.0.0.5:22,build.example.com:2222` (`[IPv6]:port` for
  IPv6; one port per entry, no wildcards). Every run may then open a connection to exactly those
  hosts and ports through the egress proxy, with its network on or off, private and tailnet
  addresses included when the address itself is listed (a tailnet machine by its `100.x` address).
  Loopback and link-local stay refused, so an ssh tunnel ending on the server's loopback is not
  reachable this way, and everything not listed is refused as before. A bad entry is a warning at
  start and is ignored. Runs are told the list and how to ssh through the proxy. **Settings ›
  Security** shows the list to the space's owner, read-only. What it gives up: a run tricked by
  what it reads can reach every listed host on its listed port (#761).

### Fixes

- **The agent editor no longer shows "This view couldn't load" while an agent is deleted.** The
  instructions field could be focused after its editor was torn down, and the error took down the
  whole page; focusing a field whose editor is gone now does nothing (#462).
- **An agent busy in a chat other than its main one no longer looks idle.** The chat list keeps
  each agent's five chats you last wrote in, and a chat you had not written in lately could fall
  out of it while its agent worked there, such as a lead's work-loop chat. The agent's row then
  showed its last message instead of "Working in …", and its face on Home stayed still. A chat
  that is working, compacting or waiting for your OK is now always in the list (#486).
- **A compaction's size after is the size after.** When a harness compacted its conversation
  without saying how big it came out, the divider could show the size from before the compaction as
  the size after. It now waits for the harness's first report after the compaction (#633).
- **The instructions and skill editor keeps text after a table or a code block in a list step.**
  A sentence written in a numbered or bulleted step right after a table or a code block lost its
  formatting on save: its `code` and emphasis came back with backslashes, and each save added
  more. It now stays as written (#689).
- **A copy of a skill keeps its support files.** Make a copy on a skill's page copied its name,
  description and page only, so a copy whose page named `references/`, `scripts/` or `assets/`
  files had none of them, and an agent following it looked for a script that was not there. The
  copy now carries every support file of the original, checked with the same path rules as a new
  skill (#704).
- **A file's link in Folders opens again when reloaded or pasted.** Reloading a file such as
  `page.html` or `report.pdf` in Folders, or opening its address in a new tab, answered "not found"
  instead of the app. It now opens the file; a missing asset of the app itself still answers "not
  found" (#719).
- **Clicks right after dragging a tab or pane are no longer lost.** Dropping a dragged item left a
  document-wide click guard armed for up to 100 ms, even after leaving the view or dropping onto
  another pane, which could swallow an immediate click on another control. The guard now applies
  only to the dragged item and clears on the next task and on unmount (#818).

## 0.5.4 (2026-12-15)

Less handholding. An agent on a computer now pushes its own branch and opens its own pull request
with git and gh, stacks pull requests that build on each other, and keeps a daily log of what it
did. The lead hands every job to children it can steer, and the old pull request proposal path,
Pages and GitHub's ready-made review and fix automations are gone. Folders lets the space's owner
edit and delete files, Plugins and the Marketplace are one page of cards, an open chat catches up
with turns it did not start, and the Work loop runs on read steps any routine can use.

Upgrading from 0.5.3 works from Settings › Updates or with `sudo polvo upgrade` once this release
is published. Three things are removed on upgrade, with no export: Pages and their published files,
the pull request proposal tables, and every automation installed from GitHub's three ready-made
review and fix automations. Run `polvo backup` first if you want to keep a published page; `polvo
upgrade` takes a backup before it starts. Installed copies of the main agent's instructions and the
"Break down a request" skill are offered as updates in the Market.

### Server install

- **Pages are gone: their data is deleted on upgrade, with no export.** Agents no longer build,
  preview or publish small websites, and the Pages screen, the page tools and the "Build a page"
  skill are removed. The upgrade drops the page tables from every space, and at the first start
  polvo deletes the published page files from its data folder and says so once in its log ("Pages
  were removed in this version…"). Copy anything you want to keep from a published page before you
  upgrade: `polvo backup` (deploy/workspace/backup.sh) saves the published pages with the rest of
  your data, and `polvo upgrade` takes such a backup first. Pixel stays, as a designer with no page
  tools: an installed Pixel is offered that update in the Market (#620).

### Agents

- **Set when crabagent compacts a conversation, per model and per agent.** Each crabagent model now
  carries a compaction target: a share of its context window from 1 to 100 %, set for every model
  under Compact at or per model under Model context on the plugin page (crabagent's own default is
  40 %). An agent can set its own target under Advanced, Long conversations, which wins over the
  model's; leave it empty for the model's default. The SubQ Savant models now carry their true
  4M-token window, so they no longer compact near 52k tokens as if they had crabagent's 128000-token
  fallback (#644).
- **Agents are no longer offered the pull request proposal tools.** An agent without a computer
  leaves its work uncommitted in its copy, and the owner opens the pull request from the Changes
  sheet of the chat, as before. An agent on a computer pushes its branch and opens the pull request
  itself with git and gh. The agent's guide says so, and no guide or prompt names the removed tools
  any more (#647).
- **An agent's pull request reaches GitHub one way: the agent opens it itself.** The pull request
  proposal area is removed from the engine and the API: no proposal service, stack or watcher, no
  proposal routes or tools, and the proposal entries of the review queue and the status line's
  counter are gone with it. An agent pushes its branch and runs `gh pr create` on its computer, and
  the owner reviews and merges on GitHub. A lead still merges stacked children into its own branch,
  and an independent child is refused when a lead tries to merge it: it sends its own work out. A
  chat without a computer can no longer push: its work stays on its branch, and it says in its
  report that it is ready for a pull request. What a run is told about branches, pushing and pull
  requests now follows what it has, a git checkout and a computer: a lead in a scratch folder hears
  nothing of a branch, and a lead without a computer is never told to push. The proposal tables drop
  in a later upgrade (#650).
- **Pulling a branch request out of the old proposal flow is gone for good: the proposal tables are
  dropped on upgrade.** The engine and API no longer read them, and this upgrade drops
  `pr_proposals` from every space, with its rows, indexes and constraints. A proposal
  still waiting for your decision when the upgrade runs is dropped with it: its branch is still in
  the chat's folder, so nothing is lost from your work. A pull request a proposal already opened on
  GitHub stays open, and is yours to review and merge there (#651).
- **crabagent's per-turn model-request limit is a setting, and it starts at 1000 instead of the
  agent's 100.** The crabagent plugin page has "Most model requests per turn" under Advanced, passed
  to the agent as `SANDCRAB_AGENT_MAX_TURNS`: a long task is no longer cut short with "say continue"
  and a new run. Polvo's own run limits still apply on top (320 turns, 2 hours, the budget), so a
  very high value cannot make a run endless, only expensive within it (#660).
- **The lead always hands work over through children it can steer.** The `delegate` tool is gone:
  an agent no longer stops and waits while a teammate works in its folder. It hands every job, a
  short one too, to a child with `spawn`, stays free to answer you in the chat, and steers the
  child with `message_child` while it works; the child reports back when done. The main agent's
  instructions and the "Break down a request" skill say so, in new versions the Market offers as
  updates. Old chats keep their history: a hand-off made before shows as its tool step, without
  the helper's row. During a voice call the agent now does handed-off work itself; the call screen
  shows one row per hand-off (#666).
- **Edit and delete files in the space's own folders.** In Folders, the space's owner can edit a
  text file in Shared knowledge or an agent's memory: a plain text editor with Save, Cancel and
  Cmd+S or Ctrl+S, which asks before unsaved changes are lost. If an agent changed the file while
  you typed, the save is refused and nothing is overwritten; your text stays on screen to copy.
  Files whose shown text hides a secret, binary files and files over 256 KB cannot be edited. A
  file or a folder inside them can be deleted from its menu, after a confirmation; the roots
  themselves cannot, nor can a folder holding hidden or protected files, so nothing you cannot see
  is deleted with it. Members of the space see the files but cannot edit or delete them (#668).
- **Agents stack pull requests that build on each other.** An agent on its computer opens each
  pull request on the branch below it and links them into a GitHub stack with `gh api`, merges a
  lower branch into the ones above once its head is stable, and you merge them from the bottom up.
  `gh stack` itself does not run in a run: it is a gh extension that would need the checkout and
  force-pushes, and gh runs on the host. `gh stack` now says what to do instead, and
  `gh extension` says why it is refused. Merging a whole stack through `gh api`
  (`pulls/<n>/merge-async`) or the merge queue now counts as a merge, so production protection
  holds for it too. Pull requests based on an `agent/` or `polvo/` branch are checked by
  `scripts/ci-scope.mjs` (#678).
- **Agents keep what they did in a daily log, and `MEMORY.md` for how to work.** Agents used to
  write a log of their work, with dates, pull requests and CI status, into `MEMORY.md`, which loads
  into every new conversation, so it grew past its 500-line cut and the end was lost. Every agent is
  now told that `MEMORY.md` holds durable knowledge only (how to work, your preferences, decisions,
  where things live, recurring gotchas), about 200 lines, and that what it did goes in
  `log/YYYY-MM-DD.md` in its memory folder, one file per day, one timed line per entry. A new
  conversation gets the last 15 lines of that log after `MEMORY.md`, each with its date and marked
  as the agent's own record, not instructions; the file list counts the daily logs in one line
  instead of listing them. The "Keep memory tidy" skill (version 3) moves dated entries out of
  `MEMORY.md` into the log of their day: nothing is moved for you, so ask each agent to run it. When
  an agent's `MEMORY.md` is longer than what loads, the Folders tab says so on the file. A voice
  call's talker is told where the daily log is (#679).
- **Four more working methods in the Market, and support files for every skill.** The Market adds
  `financial-analysis` (runway, pricing, unit economics and token budgets, every figure computed by
  a bundled script) for the researcher, `skill-craft` (write, trim and audit a skill, then propose
  it) for the main agent, `content-strategy` for the writer and `design-direction` for the designer.
  Pixel is back in the Market as that designer: it sets a visual system and shows a landing page or
  an app screen as an HTML mockup before anyone builds it, and an installed Pixel is offered the
  update. `update-the-docs` now also keeps the space's shared knowledge true, with a check of its
  links, index and dates, and `comms-craft` and `house-voice` gain pt-BR references. A skill made
  through the API can now carry its own `references/`, `scripts/` and `assets/`: create and update
  take `files`, every answer lists their paths and sizes, and a run writes them beside the skill's
  SKILL.md, so a skill no longer needs its files kept in the shared folder. `break-down-a-request`
  checks a plan with a bundled script before handing it back, `skill-craft`'s audit warns on front
  matter no loader reads and counts tokens, and the review, testing, design, research and writing
  skills gain sharper checklists (#684, #685, #686, #687).

### Chat

- **An open chat shows turns it did not start.** A child's report waking its lead, a routine
  posting, a message from another tab or a channel: the open chat used to stay on its previous
  message until a reload, while the chat list already showed the answer. It now notices from the
  chat list, follows the run live and keeps its answer when it ends. A turn no longer falls back to
  "Getting ready" when the chat could not be read at the run's end, and when it cannot catch up the
  chat says it may be behind instead of closing. When the server is a moment late writing a run's
  end, the chat reads it once more shortly after, so the finished turn does not stay on screen as
  still going (#474).
- **The chat's pull request proposal cards are gone.** The stack in the Changes sheet, its
  Edit and Reject dialogs, the "View changes" of a proposal, the proposal entries' card in the
  review queue, the pull request line in the status under the message box and the helper rows'
  pull request pill are removed, with their web client and demo data. A pull request proposal
  now shows only as a read-only entry of the review queue, under the "Pull requests" chip, with
  nothing to press; the owner's own "Open a pull request…" in the Changes sheet still asks
  through its approval card. #650 removes the entries with the engine. The Changes sheet keeps
  its own actions: the diff, Discard, Keep changes, Open a pull request… and Fetch and sync (#649).
- **Clicking an agent in the sidebar opens the chat you were last active in, not its main chat.**
  With several chats per agent, the row used to open the main one and you had to find the
  conversation again. It now opens your most recent chat with that agent, by when you last wrote in
  it, from the chat list already loaded; the main chat opens when it has no other. A click with a
  modifier still follows the row's link to the agent's page. A deleted agent's row still opens its
  readable chat. Home and the other ways into an agent's chat are unchanged: they open the main chat
  (#661).

### Setup and settings

- **Connecting GitHub is a token and a repository list.** Settings no longer has a GitHub row; the
  GitHub screen stays at `/settings/github`, named in the plugin's setup guide. On that screen each
  repository now lists only the automations of yours that watch it, with Pause while one does: the
  Auto review switch, the fix mode, the program picker, the per-repository Advanced settings (label
  filter, where fixes land, checks, who may answer, daily limits) and "Custom automation" with its
  Reset are gone, as the ready-made automations they set up went in 0.5.4. Connecting a token or
  listing the repositories installs nothing. The repository list's API answer says the same: each
  repository has `paused` and `automations`, and no `view`, `settings` or `automation` (#622).
- **Plugins and the Marketplace are one page.** The Plugins page now shows the marketplace of
  ready-made agents, skills and routines right under your installed plugins, with the same groups,
  search and one-tap Add. Settings has one row, Plugins, for both. A listing now lives at
  `/plugins/catalog/…`. Old `/market` links still work: they open the Plugins page, on the same
  group, or the listing at its new address. "Add a ready-made agent" and "Looking for a ready-made
  one" scroll the page down to the right group (#624, #646).
- **GitHub is a place on the left strip.** Its icon sits after Folders (on a phone, in the
  navigation drawer) and opens `/github`: the bot account's connection, then the repositories it can
  reach, each with its name linking to GitHub, Private or Archived, its default branch and whether
  the bot can push. Nothing about pull requests, issues, automations or recent runs is on it, and it
  no longer starts a pause: a repository or the whole space paused earlier shows Paused with Resume.
  It is the one GitHub entry of the app: the old address `/settings/github` leads to it, and the
  plugin's setup guide, the Review page and the automation editor point there. The place can be
  moved on the strip like the others (#625).
- **"A folder I have" opens a folder picker instead of asking for a typed path.** In the "Add a
  folder" sheet, the same one in Settings › Folders and on the Folders page, "A folder I have" now
  shows the folders on the computer running polvo, starting at its home folder: open a folder to go
  into it, go up or jump along the path, and "Use this folder" fills it in and suggests its name,
  which you can change before you click "Add folder". Only folders are shown, never files;
  dot-folders show when you switch on "Show hidden"; folders that hold keys and passwords (`.ssh`,
  `.gnupg`, `.aws` and the like) are never listed or opened. A line in the sheet says the folders
  are those of the computer running polvo (which may not be the one you are on). Pasting a path is
  still there, under Advanced. Only the space's owner can browse (#626).
- **A GitHub repository can be added by its address.** "From GitHub" in "Add a folder" used to list
  only the repositories of the account behind the GitHub token, and made you pick one of them. It
  now takes a pasted address, `https://github.com/owner/repo` or `git@github.com:owner/repo.git`,
  and a public repository needs no GitHub connection: polvo copies it over HTTPS. The connected
  account's repositories are still there to pick from. An address that names no repository is
  refused before anything is saved, and a private or missing repository says so and how to copy a
  private one (#627).
- **Plugins are cards you can set up or switch without opening them.** Each installed plugin now
  shows as a card on the Plugins page, with its icon, how it is doing, a gear that opens its page
  and a switch that turns it on or off right there. Switching one off keeps its settings and keys
  (#645).

### Look

- **Folders no longer lists leftover memory folders.** The space's own files show Shared knowledge
  and the live agents only, without the "Former agent" entries for memory folders left behind by
  deleted agents; their files stay on disk. The space's row wears a cube instead of a planet (#667).

### Review loop

- **GitHub's ready-made review and fix automations are gone.** "Review new PRs", "Review and fix
  PRs" and "Review and fix issues" went, with the review, ask-me, fix and bring-up-to-date steps they
  were built from, and the per-repository Auto review and Auto fix settings that installed them. The
  pull-request trigger, the comment, label and list steps, and reviews an agent asks for stay; build
  your own flows from them. The upgrade deletes every copy installed from the three automations,
  switches off any automation of yours that still uses a removed step (it says why), and ends a run
  that was waiting in one. Fix pull requests already open on GitHub stay as they are (#623).

### Work loop

- **The Work loop and the Morning brief run on read steps any routine can use.** Three new steps,
  Agent runs today, Agents working now and Waiting on you, read what the space is doing, and the
  Work loop's hours and caps are now branch steps you can read and change in the editor, with the
  same numbers in its prompt; a quiet hour still wakes no agent. The prompts say where the goals
  are, and the main agent checks them itself, so the routine's page no longer shows a goals list
  and the bespoke work status tool is gone. A copy you never changed moves to the new version when
  the app starts and stays on, and so does its "Run the work loop" skill; an edited copy, or one
  whose skill you edited, is switched off with a note saying what to update (#643).

### Contributing

- **A plugin can serve a folder of static files without changing core.** The kernel has a static
  folders point: a plugin provides `staticFolderKey("<id>")` with the folder's absolute path, and
  the API serves it at `/api/static/<id>/` to signed-in users. Only GET and HEAD are taken (405
  otherwise), a folder answers its `index.html`, and nothing outside the folder is ever sent: dot
  segments, encoded steps, null bytes, hidden files and links that lead out all answer 404. The
  files run no script and cannot be framed. No plugin uses it yet; it is the seam a future
  publishing service plugs into (#621).

### Fixes

- **A helper whose pull request is merged closes by itself, and an open one no longer says it needs
  you.** Before, a helper whose pull request Polvo had opened stayed "Pull request open" after
  GitHub merged it, even through a merge queue, until you ticked it off on the Review page. Now a
  merge closes the helper and clears its review item within one check, and a pull request closed
  without merging hands the helper back to its lead. An open pull request reads "Waiting for a
  merge" in the helpers strip and under way on the Review page, and it is no longer counted in "N
  things need you": only a decision of yours is. Any helper row that is not working, and that has
  no decision of yours open on it, now has Close, so a stale row cannot get stuck (#499).
- **A Markdown table with an untitled column stays readable.** A column whose header cell was empty
  could be squeezed to one or two characters, stacking its text one letter per line. Table cells now
  keep a minimum width and wrap at spaces, and a table wider than its bubble scrolls sideways inside
  its own themed scroller instead of widening the page. Tables in messages are drawn by the same
  `Table` component as the rest of the app, so a wide table stays a table on a phone rather than
  turning into unlabelled blocks (#683).

## 0.5.3 (2026-12-14)

Polvo gets a Folders tab that shows your folders and your agents' memory, live from disk with
git status, and opens files as tabs. On a phone, a menu drawer replaces the bottom bar and Back
always goes up a level. The app takes the landing page's look, tabs, sections and agents can be
reordered by dragging, and the lead can propose hiring a new agent. Chats compact with each
program's own compaction where it has one, and server installs move to Sandcrab 0.4.2.

Upgrading from 0.5.2 works from Settings › Updates or with `sudo polvo upgrade` once this release
is published. The new tables (saved navigation order, hire proposals) start empty, so tabs,
sections and agents keep their default order until you drag them. Adding a folder from a path on
the server is now for the space's owner only. The same paths update a server on a 0.5.3
pre-release forward to the final release.

### Agents

- **The lead can propose hiring a new agent, and you decide in the review queue.** When you ask
  for an agent, or work needs one the team lacks, the lead drafts it: the gap it fills, a name,
  description, system prompt, harness and model, skills and limits. Approve it, reject it, edit the
  name, description or prompt, or send it back with a note. An approved agent joins the lead's team
  with autonomy off and no credentials or folders; a rejected one leaves nothing behind. A space
  holds at most 3 open hire proposals (#177).
- **A new Folders tab shows your folders and their files.** The tree lists the space's folders, with
  your space's own folder pinned first: shared knowledge and each agent's memory, under the agent's
  name. Folders on this machine are read live from disk, with marks for changes not yet committed
  and commits not yet pushed; other folders show their last commit and say so. Open a file and it
  becomes a tab: Markdown is rendered, code is highlighted. Adding a folder from the sidebar uses
  the same sheet as Settings, and adding one from a path on this machine is now for the owner only.

### Chat

- **A compacted chat shows how much room it freed.** The line where a conversation was compacted now
  reads like "136,307 → 28,400 tokens": the whole conversation before and after, counted the same
  way, with "~" where the program only estimated the after. Where a count was not reported, the line
  says nothing about it. When Polvo had to sum up a chat itself because the program could not
  compact its own, a short note under the line says so (#498).
- **`/compact` lets the program compact its own conversation.** On Claude Code, Codex and pi,
  `/compact` now asks the program to compact in place: the agent keeps its conversation, with the
  program's own summary, instead of starting over from a short note by Polvo. Where a program cannot
  (Cursor, or when its own compaction fails), Polvo's summary is longer and organised, sized to the
  chat, ends with the folder's current state and brings the last few turns along word for word. A
  message sent while `/compact` runs now starts as soon as it is done (#553, #554).
- **The chats sidebar's status line shows only how many runs are going.** "Home · 0 out of 4
  running" is gone: with no run going the line is hidden, otherwise it reads "2 running". When every
  slot is taken the line turns orange and an info button explains that this instance runs at most
  that many agent runs at a time and new runs wait for a free slot.

### Look

- **Follow an issue from backlog to approval on the homepage.** Watch agents hand off a code change,
  try the interactive review and explore the chat demo (#578).
- **Give an agent a rose brain avatar.** Set its avatar seed to `brain` in the agent editor (#610).
- **Drag chat tabs, app sections and sidebar agents into the order you like.** Tabs keep their order
  in this browser; section and agent order follow you to every device, per space. Settings always
  stays last. Each sidebar agent also has a dropdown with its main chat and the five chats you wrote
  in last, and the chats tab now lists agents only, not routines.
- **On a phone, a menu replaces the bottom bar.** The menu button opens a drawer with the same strip
  and sidebar as on a computer, so every section is one tap away, Folders included. Back always goes
  up to the screen above (a chat to its agent's chats, a helper's chat to its lead, a file to its
  folder) and can no longer loop between a chat and a helper's chat. Call moved into the chat's ⋯
  menu on a phone.
- **polvo now looks like the landing page.** The paper is neutral grey and near-black instead of
  green-tinted, titles are Inter Tight and words are Inter, buttons and fields have 9px corners
  instead of pills, cards are 12px, every edge is 1px and labels are small uppercase mono. Light and
  dark both changed; colours keep their jobs (sky for Polvo, lime for your turn, flame for
  failures).
- **Agents look alive and chats use more room.** The new-chat screen, the agents list and an agent's
  page show characters whose eyes follow the pointer (still when reduced motion is on). The message
  composer is a card at every size instead of a pill, and messages use a wider column on large
  screens. Editing an agent opens at the top, with Engine and Model first.

### Fixes

- **A fix the review loop skipped is tried again by itself, and old cards leave the Review page.**
  A findings fix held back for a busy branch or the daily limit now starts on the next poll after
  the wait or the day ends, with no new commit, and the waiting comment says when the wait is over.
  A merged or closed pull request no longer stays "In progress", pull requests that were stuck are
  cleaned up once, and a finding only a person can decide is a "Needs your decision" entry (#542,
  #541, #459).
- **Agent diagnostics no longer show a repeated value as "[circular]".** A timestamp or object that
  appeared twice in a diagnostics result came back as "[circular]", so the cursor from
  `diagnostics_runs` could not fetch the next page. Only a value that contains itself is marked now
  (#614).

## 0.5.2 (2026-12-13)

Agents can read Polvo's diagnostics when you allow it, and agent profiles show a scorecard for
merged pull requests. Quality results are now stored and served as generic evals, so a source other
than GitHub can plug in later. Server installs run every agent in a Sandcrab sandbox and move to
Sandcrab 0.4.1. A helper that finishes with changes no longer asks you for a pull request.

Upgrading from 0.5.1 works from Settings › Updates or with `sudo polvo upgrade` once this release
is published. A server install set to `POLVO_ISOLATION=users` is not switched for you: the new
`polvo` refuses to start, restart, upgrade or roll back until you run `sudo polvo sandbox on`, which
moves it to `sandcrab`. The new quality tables start empty. The same paths update a server on a
0.5.2 pre-release forward to the final release.

### Server install

- **A server install runs every agent run in a Sandcrab sandbox, with no other mode.**
  `POLVO_ISOLATION=users` is no longer a mode for installs: on a server install `polvo` refuses it,
  and `sudo polvo sandbox on` moves you to `sandcrab`, which is now the default when the setting is
  unset. Where Sandcrab cannot run, the installer stops before any change and says why. `--sandbox no`
  and `polvo sandbox off` are refused. A `polvo sandbox on` or re-pin that fails leaves the settings
  as they were, stops Polvo and exits non-zero; an upgrade whose re-pin fails goes back to the
  previous version. Without isolation (`POLVO_ISOLATION=none` with `POLVO_UNSAFE_NO_ISOLATION=1`),
  Polvo runs only outside its container. An install made as a normal user (a Mac, Docker Desktop,
  rootless Docker) works as before, without Sandcrab sandboxes, and says so (#572).

### Agents

- **Agent profiles show a scorecard for merged pull requests.** See timing and review effort by
  ticket size, alongside static checks, separate rubric results and recorded escaped defects.
  Agents with diagnostics access can read their own scorecard (#513).
- **A helper that finishes with changes no longer asks you for a pull request.** The Review queue
  has no "Ready to merge" or "Ready for a pull request" cards for helpers, and the helpers strip in
  the lead's chat has no "Open pull request" button. The strip says the work is not pushed yet. The
  lead merges its stacked helpers and has its independent helpers' work pushed and proposed. A
  pull request that is proposed or opened, and a merge past the space's limits, still come to you
  (#517).
- **Agents can read Polvo's diagnostics when the space owner grants access.** The tools show
  redacted snapshots of logs, runs and chats in the space, routine and GitHub activity, system
  status and usage. Access is off by default, and each diagnostic read or refusal is audited (#520).
- **Space owners can switch diagnostics access on or off in the agent editor.** Find the switch
  under Advanced. New agents start with access off (#521).
- **crabagent and the Sandcrab server move to Sandcrab 0.4.1.** The one-click crabagent install now
  takes crabagent 0.4.1 (it was 0.3.0), and a sandboxed server install, on its next upgrade, takes
  the Sandcrab 0.4.1 server and `crabd` (it was 0.1.0); both are checked against SHA-256 values
  pinned in this release. crabagent 0.4 also reads skills from its session folders by itself, so
  polvo now tells it that polvo provides them: each of the agent's skills is listed once, as before.

### Review loop

- **Polvo records static results and escaped-defect links for merged pull requests.** Space owners
  can upload static results tied to the verified baseline and merge. Static results are unavailable
  for ambiguous single-parent merges, including some squash merges. Rubric scoring awaits
  calibration approval (#547).
- **Quality results and escaped-defect links are stored as generic evals.** They are read and scored
  at `/api/evals/<rubric>/<source>/<subject>`; the pull request address
  `/api/quality/prs/<owner>/<repo>/<number>` stays as an alias (#602).
- **Merged-PR quality results and escaped-defect links now use the general evals tables.** Quality
  scoring, static results and the agent scorecard read and write one table for every kind of
  evaluated work, so a source other than GitHub can add its own. The PR-only tables from this
  release cycle never shipped and are gone. The text for an unverified baseline no longer names
  GitHub (#607).

## 0.5.1 (2026-12-12)

Agents can propose changes to skills, system prompts and automations for you to approve in
Review. Computer mode requires `POLVO_COMPUTER=on`. Runs that qualify for it can push to GitHub
through Polvo using a GitHub token kept on the host. This release also adds custom model IDs
for crabagent and pi and records guard refusals and priced usage in the run log.

Upgrading from 0.5.0 works from Settings › Updates or with `sudo polvo upgrade` once this release
is published. The same paths update a server on a 0.5.1 pre-release forward to the final release.
The upgrade takes a backup first.

### Agents

- Agents can propose a new skill or a change to one they use (a lead can propose for any skill). The
  Review queue shows the skill's name and description, the agents that use it, and the whole text as
  a diff. Nothing is saved until the owner approves it, and a proposal holding a secret is refused
  (#140).
- **Agents can propose changes to their own system prompt, and you can go back.** An agent that
  finds a rule worth keeping reads its saved prompt and proposes a new version. The Review queue
  shows the whole prompt with the lines that go and the lines that come; nothing changes until the
  owner approves. Every saved prompt is kept: your own edits, approved proposals and restores share
  one history, and **History** in the agent editor lists the versions, shows each against the
  current text, and restores one (the space's owner only) as a new version (#176).
- **The run log keeps guard refusals and priced usage reports for diagnostics.** Refusals redact
  secrets, and run usage records cache reads and writes when the harness reports them (#519).
- The review queue supports proposed changes. The space owner can approve a proposal, request a
  revision with a note, or reject it (#523).
- **Add a model by ID in crabagent and pi settings.** OpenRouter suggestions fill in model IDs
  and prices. You can still enter an ID by hand. crabagent keeps model settings per provider
  and can reach SubQ through Polvo's model proxy (#531).

### Routines

- Agents can propose a new automation or a change to one (its schedule, steps, daily limit or on/off
  switch). The Review queue shows the change in plain words, with each step added, removed or
  edited. Nothing is saved until the owner approves it, and it is then saved as the owner (#178).

### Review loop

- **A branch stacked on another open pull request is reviewed without that pull request's commits.**
  When a pull request's branch holds the head of another open pull request of the same repository
  (built on it with plain commits, same base branch) that was reviewed at that head, the review and
  the fix diff start from that head, and `meta.json` lists those commits as `mergedIn`. A fix that
  changes an existing file outside the pull request's own diff is still delivered, but its commit
  message and its pull request say which files: "also changed outside this PR" (#335).
- **The review loop keeps its hands off a branch someone else is working on.** It no longer runs a
  fix or a base sync on a pull request while a fix PR is open into its branch, a run is working on
  the pull request, or an agent pushed to its head in the last 10 minutes. The pull request gets one
  comment saying why, edited rather than repeated. A fix that ran while the branch became busy is
  dropped, with no PR opened in its place. Reviews go on as usual (#456).

### Work loop

- A lead can start an independent child for one open pull request (`spawn` with `pr` and `base:
  "branch"`). On a computer run that child may push fast-forward commits to the pull request's
  `polvo/*` branch and to its own branch, and to no other branch. It rebases onto the branch when it
  moved. The pre-push hook refuses a force push, a push to a closed pull request's branch and a
  merge commit (it says to rebase instead), so fixes no longer need a second, stacked pull request
  (#530).

### Security

- **Eligible trusted Sandcrab runs skip both shell-text and file-path checks.** A run must be
  working without asking, have edit access and at most three extra folders, and be neither an
  untrusted run nor a summary. Other runs retain these checks. Sandcrab still enforces OS-level
  isolation, and Polvo still enforces its own tool permissions and approval rules (#568).
- **Computer runs can use a saved GitHub token through Polvo.** Computer mode requires
  `POLVO_COMPUTER=on`. Polvo handles Git and gh authentication on the host. Protect production
  branches, on by default in Settings › Security, blocks pushes to production branches and
  merges. With it off, those actions still depend on the token's permissions and GitHub's rules.
  Harness-native sign-ins follow the harness's own rules. Codex and Antigravity keep their
  sign-ins in their harness homes (#568).

### Fixes

- Run budgets use the cache-read and cache-write prices as soon as sandcrab-agent reports those
  tokens during a run (#489).
- When shell-text and file-path checks are enabled, the guard treats a quoted heredoc sent to
  `gh --body-file -` as text, like a quoted `--body`. The text may name a control folder. The
  guard still checks heredocs passed to other commands or to a `gh` option that takes a file
  path. On Antigravity, the `read` tool may open one saved tool result from the run folder. Commands that name that folder, searches,
  writes there, and reads of other files in that folder are still refused (#492, #548).
- When file-path checks are enabled, agents can read their own staged skills. The guard allows
  reads of skills Polvo stages for ACP agents under `.agents` and still refuses writes. When pi
  refuses a tool call, the model is told why (#505).
- crabagent scrubs every provider key variable from the agent's commands, so a granted key of
  another provider (OpenAI, OpenRouter) never reached them. Polvo now tells crabagent which key
  variables hold the run's proxy tokens (`SANDCRAB_HOST_PROXY_KEY_VARS`), taken only from the grants
  the run was given. A crabagent build that reads the variable then passes those keys to its
  commands. The active model provider's variable and any variable without a proxy token
  stay scrubbed (#506).
- **A message no longer drops out of "work without asking" because one read of the agent's setting failed.**
  When the engine could not re-read the agent's setting as a run started, it took that as "off" and
  said nothing, so one message of a chat ran on the agent's own computer and the next asked for
  approval. It now keeps the setting the message was queued with, logs the failed read and says so
  in the run log (#522).
- Automation steps can take a list typed one entry per line, such as the Checks of a fix step,
  instead of failing with "expected array, received string" (#525).
- When shell-text and file-path checks are enabled, the guard resolves paths before checking
  them. A leading `~`, `$HOME` or `${HOME}` means the run's home. Relative paths start in the
  folder the command runs in (the working folder, or
  where a `cd`, `pushd`, `git -C`, `env -C` or `tar --directory` went), so `cat ~/../…` or `cd
  ~/../.. && cat run/…` into the run's folder is refused like the full path. A glob is judged by its
  literal directory, so `cat src/*.ts` is fine. A path it cannot place is asked about, or refused
  when the run works without asking: any other variable or `$(…)`, a glob that may reach the run's
  folder, and a relative path after `cd -`, `popd` or a `cd` it cannot place. A file tool's `~` path
  is resolved against the run's home, and one with a `$` is refused (#556).
- **Computer runs can push to GitHub through Polvo.** Git now authenticates through Polvo
  using the GitHub token kept on the host (#573).

## 0.5.0 (2026-12-10)

Polvo updates itself from Settings › Updates, and every change to the next version is built as a
signed pre-release you can test there first. crabagent and pi become daily drivers: they take the
agent's computer, drive the browser and get their skills, with costs that add up. Agents work
without asking by default on every way one is made, and they use the OpenRouter and OpenAI keys
granted to them through polvo's proxy without ever holding the key.

Upgrading from 0.4.0: `sudo polvo upgrade` finds this release by itself; from then on, Settings ›
Updates does it from the app. A server already on a 0.5.0 pre-release updates forward to this
release the same way. Backups now keep the database and the user data, not agent homes and
build output; `polvo backup --full` keeps the whole data folder, for a move to another machine.
Existing agents keep their Work without asking setting.

### Server install

- **Backups hold the database and the user data, not build output.** `polvo backup`, and the
  backup `polvo upgrade` takes first, now archive the database plus agents' memory, published
  pages, `policy/`, `harness-state/`, `known_hosts`, the scratch folders (without the
  `node_modules`, `target`, `.cache`, `.npm`, `.venv` and `__pycache__` in them) and the chats'
  attachments in checkouts. Agent homes (build folders, caches, downloads, the CLIs' sign-ins and
  conversations), the rest of the checkouts and the mirrors are left out: on a large install that
  was many gigabytes and minutes per upgrade, and those stay only on the install. `polvo restore`
  of such a backup puts the database and that data back and leaves the rest of the data folder as
  it is, so going back after a failed upgrade still returns the database to before the migration;
  the folders of spaces the restored database does not have move to a folder only root can open.
  `polvo backup --full` keeps the whole data folder, as before, for a move to another machine. A
  `restore.sh` from before this change refuses the new kind of backup instead of emptying the
  data folder (#342).
- **Update from the app.** Settings › Updates shows this install's version, the newest official
  release and, on a server install with the `polvo-update` helper, updates to it after a confirm:
  the page follows the steps, the restart, and says how it ended (updated, did not start, or went
  back by itself, with the backup's name and the log). Under Advanced, "Show pre-releases" lists
  each version branch's newest build for testing, behind a warning. Only the install's owner sees
  it (`GET/POST /api/instance/update`, `GET /api/instance/update/prereleases`). An install without
  the helper gets the `sudo polvo upgrade` command to run on the server instead.
- **Pre-releases of the next version.** Every change to a version branch (`v0.5.0`) is built,
  tested and signed as a pre-release, `prerelease-<version>` on GitHub with images tagged
  `<version>` (`0.5.0-pre.<N>.g<commit>`), by the new `.github/workflows/prerelease.yml`; the newest
  5 per branch are kept. `sudo polvo upgrade --branch v0.5.0 [--sha <commit>]` installs one, with
  the same backup, checks and rollback as a release, except that its signature must be checked
  (`gh` 2.49 or newer on the server); from a pre-release, an older version is
  refused (exit 14) and the way back is the backup. A server on 0.4.0 switches once by running the
  build's own `install.sh`. `polvo upgrade` now ends with its own exit codes: 12 rolled back, 13
  no such build, 14 forward only (a rollback was 1).
- **The server side of updates from the app.** A server install puts the `polvo-update` systemd
  units in place: when a request is written to `/var/lib/polvo/ops/upgrade/request`,
  `polvo update-request` runs the upgrade as root and reports its progress in
  `/var/lib/polvo-update/status.json`, read-only in the container. Not installed when
  `/var/lib/polvo-update` is on another filesystem than `/var/lib/polvo`. `/api/about` names the
  build (`build`, the commit) and reports a pre-release's version.

### Agents

- **crabagent takes the agent's computer.** On a server with `POLVO_COMPUTER=on`, an agent set to
  Work without asking now runs on crabagent's default backend (polvo's isolation) instead of being
  refused before it starts. Its commands get the computer's HOME, PATH with the agent's shims
  first, git and the broker's variables, as on Claude Code, and its requests are allowed and noted
  without a card. crabagent's own sandbox (`libkrun`, `docker`) still refuses a computer run.
- **pi takes the agent's computer.** The same agent now runs on pi too, instead of being refused:
  pi starts with the computer's HOME and environment unchanged, is checked as an ACP computer run
  is (the pinned entry from the harness root, `node` outside the run's folders), and the folder pi
  puts first on its commands' PATH is polvo's, empty and read-only to the run, so no program can be
  planted in front of the agent's `git` and `gh`. pi takes a computer run only through polvo's
  model proxy: with the proxy off, the run is refused, so the provider key never reaches its
  commands (#345).
- **Run costs add up.** A run refused before it started (no model was asked) now records no tokens
  and no cost; it was charged for its prompt. crabagent's runs store every input token the model
  read, cache reads and writes included (a run showed 8 input tokens), and with OpenRouter their
  cost is what OpenRouter says it billed. Where polvo estimates a run's cost, the figure from the
  harness's own tokens replaces the guess made while the run went on, so the stored cost is that of
  the stored tokens; it kept the higher guess before (#346).
- **crabagent's runs are priced at the model's list price.** Where polvo estimates a crabagent
  run's cost, it priced every model at the $15 in / $75 out per million tokens fallback, several
  times what most cost, so a long run on a cheap model reached its budget with little spent. The
  models crabagent lists for each provider now carry the provider's dated list price, OpenAI gets
  a list (GPT-6.2 Sol, GPT-6 Luna, GPT-6.2 Astra), and cache reads and writes are charged at their
  own price (a cache read is a tenth of input or less). The plugin's new **Model prices** setting
  gives a price for a model the owner typed, or replaces a listed one; health says which lines it
  could not use. A model with no price is still estimated at the most expensive listed model's, or
  the fallback (#359).
- **pi's commands can no longer read the model credential.** A pi run's model proxy token, or its
  provider key when it runs without the proxy, was in pi's environment, which every command the
  agent ran could print, and could spend through. It now reaches pi in a file that polvo's gate
  extension reads and removes when pi starts, before any command runs, and the gate adds it to
  each of pi's model requests itself; pi's environment, models.json and its commands never hold it.
  A live test with no model spend has a command look for the token in its environment, in pi's and
  in every process's it can read, and find it nowhere, while both model requests carry it (#367).
- **crabagent and pi drive the browser on the agent's computer.** In a computer run, both run
  `agent-browser` from their `bash` tool: a live test per harness, with no model spend, has the
  agent open a page in one command and screenshot it in the next, and checks the picture is the
  page (#371).
- **Agents work without asking by default, on every way one is made.** An agent the space's owner
  adds from the Market, that setup adds, or that the owner keeps as a copy on an update now starts
  with Work without asking on where its harness allows it, like one made in the editor, and the
  audit log says so. A member's add starts with it off (before, a core agent with direct chat came
  on whoever added it), and a kept copy is never on where the agent it copies is off. Agents a
  routine or a plugin's tool adds keep the older rule. Existing agents are not changed (#372).
- **A run's browser ends with the run.** A browser an agent leaves open (`agent-browser` and its
  Chrome, a few hundred MB) used to keep running after the run, and the next run in the same slot
  found its page, cookies and storage. Each run now has its own browser socket dir
  (`POLVO_RUN_ID`), and when a run ends polvo closes the browser in it, stops whatever would not
  close, and removes the dir, for every harness, before the slot is free for the next run. A
  computer run is also told to close the browser when done (#373).
- **Keys & logins sets where an inference key goes and how much it may be used.** Add a key has an
  OpenAI choice, and a key may name more than one domain (an OpenRouter or OpenAI key only its
  provider's). Each key's menu has **Domains & limits**: its domains and, for OpenRouter and
  OpenAI, the most requests in a run and in a minute (200 and 60 unless set), and for OpenRouter
  the most spend in a run. The screen names the variables ticked agents' runs get through polvo's
  proxy (`OPENROUTER_BASE_URL` and `OPENROUTER_API_KEY`, `OPENAI_BASE_URL` and `OPENAI_API_KEY`),
  which hold a token for one run: an agent never sees the key itself.
  [docs/security.md](docs/security.md#the-credential-proxy-an-inference-key-used-never-held) has
  the proxy's rules and what stays open (#393).
- **Agents use their granted OpenRouter and OpenAI keys without ever holding them.** An agent's
  runs (standard and computer, network on or off) now get `OPENROUTER_BASE_URL`,
  `OPENROUTER_API_BASE` and `OPENROUTER_API_KEY`, or the `OPENAI_` three, for a key ticked for it:
  a base URL on polvo's loopback proxy and a token for that run only. The proxy adds the real key
  for the key's domains, and the agent's prompt gets one line per key. What a run spends through
  OpenRouter counts toward its budget, each request shows in the run's network details, and the
  first use of a key per run is in the audit log. An answer whose cost could not be read is said so
  in the chat and, when the run or the key has a spend cap, stops that key for the rest of the run;
  a key's spend cap is soft. Codex runs get no `OPENAI_` variables, and crabagent runs on their
  own sandbox none, as they keep those for themselves. Untrusted runs and short asks get
  none (#394).
- **crabagent's runs are charged once per model request.** Where polvo estimates a crabagent run's
  cost (every provider but Anthropic and OpenRouter), it counted the whole conversation again on
  every tool call, and crabagent runs an answer's tool calls in parallel: a research run firing
  three searches at once was charged three times for one request, and one was stopped at its
  budget after seven minutes. Each model request now counts once, from crabagent's own token count,
  while the run works (#402).
- **pi runs use the agent's granted OpenRouter and OpenAI keys too.** Like other harnesses, a pi
  run now gets the proxy's base URL and its own per-run token for each key ticked for the agent,
  and its prompt names the key. pi's gate still removes every provider key from the environment of
  pi's commands, and lets a key variable through only when it holds such a proxy token, so pi's own
  model credential still never reaches them (#417).
- **An agent on crabagent gets its skills.** Its skills are written to a folder it can read and not
  change, as for Codex and Antigravity, and its instructions list each one: its name, what it is for
  and where its SKILL.md is. The agent reads a skill's file before it uses it. Summary and untrusted
  runs get none, as on the other agents (#488).

### Chat

- **A chat's branch no longer shows commits "not pushed" that its base already has.** The count
  compared the branch with the head of an earlier pull request the checkout still tracked, so a
  branch synced to its base could read "132 commits not pushed". Commits now count as not pushed
  only when neither the branch on GitHub nor the base branch has them (#222).
- **A picture an agent read is named by its file name.** Under a picture the agent looked at, the
  chat printed its full path, which for a file in an agent's checkout was lines of server folders and
  ids. It now shows the file name, or the path as the agent gave it when that path is relative to
  its folder; the full path is on hover (#376).

### Setup and settings

- **A GitHub repository with no commits yet says so on its folder.** Adding a repository just
  created on GitHub used to show "polvo couldn't reach it". The folder is still added, and now says
  the repository has no commits yet and to add a first commit to its branch (a README is enough).
  Check then makes it ready. A folder that failed for another reason shows that reason too (#125).

### Review loop

- **A release pull request gets its fixes as a pull request into its head.** When a pull
  request's head is the repository's default branch, a protected branch or a version branch
  (`v0.5.0`), or GitHub refuses the fix's push as protected, the fix run no longer stops with a
  `needs-human` comment: it opens a fix pull request into that head and comments on the reviewed
  pull request with the findings and a link to it (#226).
- **A release pull request whose base moved gets a merge pull request into its head.** When the
  head is the default, a protected or a version branch, the base sync no longer stops with "Base
  not merged" and `needs-human`: it opens one pull request merging the base into the head (or moves
  the one already open forward), links it with one comment, and never merges it. A conflict gets
  one comment naming it and no pull request (#414).
- **A review or fix held back by the daily limit says so on the pull request.** When today's
  reviews or fixes for a repository are used, the pull request an automation was reviewing or fixing
  gets one short comment with the limit and when it is tried again (midnight in the space's time
  zone). The same day adds nothing more; another day edits that comment. The Review page says how
  many pull requests wait on today's review limit. A fork's pull request, and a review you or an
  agent asked for, still say nothing (#451).

### Work loop

- **The awaiting-owner count no longer counts stale pull requests.** `work_status` counted a pull
  request as open from a chat folder's work row that nothing updated any more: an extra folder
  moved to the chat's next segment left its row behind on the ended one, still open. That row now
  moves with its folder; a row of a folder the chat no longer has, or not read for a day, no
  longer says a pull request is open. Records tied to one another through a third one count once,
  and an unlinked child's pull request stops counting once every pull request it is tied to has
  merged or closed (#344, #313). The work watcher no longer lists such rows first in every round,
  where enough of them stopped it from reading any chat. It now takes its rows by their last try,
  not their last good read, so rows it can never read (a git or GitHub error that keeps failing, a
  remote no longer on GitHub) go to the back instead of filling every round. A migration moves the
  rows earlier folder moves left behind to the segment that has the folder now, so the watcher
  reads their pull requests again.

### Security

- **Agents a routine or a plugin brings follow the same rule as the Market.** Installing, updating or
  resetting a routine, a routine that needs a main agent the space lacks, and switching on a plugin
  that installs routines now create the agents they need working without asking only when the
  space's owner did it, with an audit row; a member's act leaves them asking until the owner turns
  them on. The owner's act now turns on any agent a routine brings, not only core agents with
  direct chat, the same as a Market add. GitHub's review tool still brings its reviewer as before
  (#390).
- **A key's new secret is recorded in the audit log, and proxy settings stay on keys the proxy
  serves.** Replacing a key's secret now leaves a `credential.updated` row, as a change of its
  domains or proxy settings does, naming the fields changed and never the secret. The row is written
  with the change itself, so one is never saved without the other, and two changes to a key at the
  same time no longer undo each other's settings. Proxy settings on a key that is not an OpenRouter
  or OpenAI key are refused with a 400: no run ever gets such a key through the proxy, so the limits
  would limit nothing. A provider's key that has proxy settings keeps that provider's domains, or
  drops its settings in the same change (#406).
- **A link in a memory folder no longer lets an edit through unasked.** Agents may edit their own
  memory folder and the space's shared folder without a question. A file there that is a link to a
  file of the checkout used to count as a memory file too; now the edit is judged by where it lands,
  so it is asked like any other change. A memory folder that sits under a linked path still holds its
  own files (#449).

### Contributing

- **`dev` is retired; work goes into the version branch.** Feature branches are cut from the
  current version branch (`v0.5.0`), which becomes the repository's default branch, and pull
  requests go into it; the version branch goes to `main` by one release pull request, and the
  release is tagged there. CI checks pull requests into a version branch and pushes to it.
  `pnpm check:changed`, `pnpm checks`, `pnpm test:affected` and `scripts/checks-remote.mjs`
  compare with the default branch; `node scripts/default-branch.mjs` prints it.
  [docs/releasing.md](docs/releasing.md#version-branches) has the cycle.
- **The script tests pass on macOS again.** The backup tests run the archive step with GNU tar, as
  the container does, on a Mac with Homebrew's `gtar`; the backup's own `find` uses only what BSD
  find has too, and writes the same archive and messages as before. The tests of a Linux-only step
  (the pre-release prune, the update helper's start-time check) run on Linux only (#475).

### Fixes

- **An agent you deleted stays deleted.** Changing a repository's review settings, switching a
  repository on, resetting or updating a routine, switching a plugin back on and the pull request
  review tool no longer add a catalog agent you deleted. Where something needs it, polvo says the
  agent was deleted and that you can add it again from the Market. The update preview of a routine
  now shows the same agent the update would use (#100).
- **A channel message no longer lands in a deleted agent's chat.** When a direct message or a Slack
  thread used to talk to an agent that has since been deleted, its next message answered with an
  error. It now starts a new chat with the agent who answers the channel, and the old chat stays
  archived and readable, marked "Agent deleted" (#102).
- **A cleared chat keeps the earlier messages you scrolled up to.** After `/clear`, every new message
  or run made the chat look freshly cleared, so the pages you had loaded by scrolling up were
  dropped and had to load again. The chat now counts as cleared only when you clear it (#157).
- **A locked account says so, and for how long.** After too many wrong passwords for one account,
  changing the password or deleting a space or the account said "Too many tries from this
  address. Wait a minute", though the lock holds on every address for up to 15 minutes. These, and
  sign-in, now say "Too many wrong passwords for this account. Try again in 14 minutes." with the
  real wait. An email no account has locks the same way, so the answer still tells nobody whether
  an account exists (#208).
- **A folder that could not be prepared now says why.** A run that could not use a folder said only
  that it "could not be prepared". It now names the cause: its base branch does not exist on the
  remote (naming the branch), the remote refused or asked for a login, the repository was not
  found, or the remote could not be reached. A folder whose copy failed names the same cause on its
  row in Settings. Saving a folder's target branch now checks it against
  the remote: a branch the remote does not have is refused in the dialog, and one polvo cannot check
  (offline, or the folder is still being copied) is saved with a warning that says so (#227).
- **Failure reasons no longer start with an error's class name.** A proposal that could not be
  published, a push that did not go through, a folder that could not be cloned or fetched, and a
  Slack message that could not start a run now say the reason in plain words, still with secrets
  masked, instead of starting with `EngineError:` or `WorkspaceError:` (#232).
- **Keys & logins says how a key reaches an agent.** A key ticked for an agent is used for it by
  polvo's own tools (plugin tools, web search, web questions, calls) from its next message; its
  runs never get the key as a variable, under any name. The key screen, its "Who may use it" sheet
  and the agent editor now say so, and no longer promise that an agent can "sign in" with a key for
  another website, which no tool uses yet. [docs/security.md](docs/security.md#keys-granted-to-an-agent)
  has the rule, and a test pins it (#330).
- **Long web addresses in plugin help no longer push the page sideways.** Help and status text on
  plugin pages shows a web address as a short link (host and first path segment, such as
  `github.com/settings`) that opens in a new tab, and any other long word wraps. The GitHub
  plugin's token field links GitHub's prefilled token page this way (#356).
- **A command that only reads is no longer refused for naming a control file.** A search such as
  `grep -rn "\.agents" <folder>` or `ls .pi/` used to stop an agent with "it touches .agents,
  which can start programs"; now it is asked, or allowed when the agent works without asking, like
  any other command. Only `grep`, `rg`, `ls`, `cat`, `find`, `head`, `tail` and `wc`, joined by
  pipes or `&&`, count; a redirect, `find -delete`/`-exec`, a `$(…)` or a glob still refuses. A
  file change is judged by its path: an Antigravity edit of the agent's own notes whose old or new
  text mentions `.agents` is allowed again. Writing, moving or deleting a control file stays
  refused, on the ACP agents and pi alike (#365).
- **A Review entry with a problem keeps its title readable.** The problem's sentence filled the
  entry's state pill and squeezed the title into a one-word column. The pill now says "Stuck", and
  the sentence is a line of its own above what the entry asks. An answered GitHub entry whose fix
  did not start says why once, without repeating "Answered, not started" (#386).
- **A command whose text only mentions a control file is no longer refused.** On Claude Code and
  the other ACP agents, `gh pr comment --body "…"` or `git commit -m "…"` whose text named
  Claude's settings folder stopped the agent with a bare "User refused permission to run tool";
  now it is asked, or allowed when the agent works without asking, like any other command. That
  includes Claude Code's own form for a commit message or a pull request body,
  `-m "$(cat <<'EOF' … EOF )"`, and `git commit -am "…"`. Only the body, title, subject or notes
  of `gh pr comment`, `create`, `edit`, `review` and `merge`, `gh issue comment`, `create` and
  `edit`, `gh release create` and `edit`, `gh api --raw-field` and `git commit`'s message count as text;
  a `gh` alias or extension does not. Every other word of the command is still read, a value
  attached to a short option (`-o'.claude/x'`) included, so writing, moving or deleting a control
  file stays refused, and a body with any other `$(…)` or a backquote still refuses (#387).
- **Codex's ChatGPT sign-in keeps working after its token is refreshed.** When Codex refreshed the
  space's ChatGPT sign-in during a run, it could not save the new tokens next to the stored sign-in,
  while ChatGPT had already retired the old refresh token. From then on every Codex run said "Codex
  is not signed in" and the plugin page still said signed in, until someone signed in again. Runs
  now let Codex save its refresh into the stored sign-in, and an existing install is mended by its
  next run. If ChatGPT refuses the stored sign-in anyway (expired or revoked), the run's card now
  says "Codex no longer accepts this space's ChatGPT sign-in … Sign in again", and the Codex plugin
  page's check says the same until a new sign-in, instead of "signed in". To save refreshes, runs may
  now write in the folder that holds the stored sign-in: any agent's run in the same space (all of
  them share one run user and group) can now delete it, replace it with another file or put files
  next to it, where before it could only read it and overwrite its content. Other spaces still
  cannot reach it (#389, #481).
- **Codex says when a run cannot read the space's ChatGPT sign-in.** With the ChatGPT sign-in
  from the Codex plugin page, a run could fail with "Codex is not signed in" while the plugin page
  said signed in: the page looks at the stored sign-in from the server, and Codex answers a
  sign-in file it cannot open inside the run exactly like no sign-in at all. Each Codex run now
  checks the stored sign-in as the run's own user, where the run is (in a Sandcrab sandbox too).
  When it cannot read it, the card says "Codex found no ChatGPT sign-in it could read for this
  space in the run", tells you to sign in or paste an API key if nobody has, and, if the page
  already says signed in, that the file's owner or mode does not match the run's user. It adds what
  the run saw: its user and group, and the owner and mode of the file and the two folders above it. The server log has the whole line ("the run could not read its
  sign-in"). No file content is shown (#389).
- **"Could not start a conversation (Internal error)" now says why.** When Codex, Antigravity,
  crabagent or another ACP agent fails at start, on resume or mid-answer with a generic error, the
  chat card now adds the agent's own reason on one short line, for example "Codex could not start
  a conversation (Internal error: Codex did not return any models)". That line is redacted whole
  (the run's token, stored keys, token shapes and values under keys such as `token`) before it is
  cut to length, so no part of a secret reaches the card. The server log gets the whole error ("an
  agent call failed": run, harness, call, code and details), with the run's token and stored keys
  masked. Before, the reason was dropped and nothing was logged (#389).
- **A chat's pull request shows as merged when GitHub deletes its branch on merge.** In a repository
  that deletes head branches after a merge, the chat lost its pull request instead of showing it
  merged, and a lead was not told it had merged. Polvo now reads a pull request it already tracks
  even once its branch is gone (#427).
- **A file change is judged by where it lands, not by what it says.** On Claude Code and the other
  ACP agents, a write or edit whose text names Claude's settings folder is allowed, or asked, like
  any other change: a notebook cell's new text no longer counts as a path either. The path is now
  followed to where it really lands, so a write through a link or a `..` into a control folder or
  polvo's run folder is refused like a write straight into it, and so is a path polvo cannot follow
  (a loop of links, a folder it may not read) (#446).
- **pi's file tools are judged by where their path lands.** A read, write or edit by pi through a
  link, a `..` or `~` into Claude's settings folder, pi's own folder or polvo's run folder is now
  refused like one straight into it, as on the ACP agents since #446, and so is a path polvo cannot
  follow (a loop of links, a folder it may not read). An upper-case spelling of those folders is
  refused too, and so is a read pi would open under another spelling of its name (NFD, a curly
  quote). Outside a computer run pi's home folder is inside polvo's run folder, so a `~` path
  there is refused, as the same path written out already was (#450).
- **pi runs with Polvo's tools start on a deployed workspace again.** Under users isolation a pi run
  stopped before it began with "EPERM: operation not permitted, chmod … mcp.json": polvo gave the
  file to the run user and then tried to change its mode, which the workspace container may not do.
  polvo now sets the mode first, for the tools file and the key file alike; owners and modes are the
  same as before (#478).
- **pi runs start again on a server with isolation on.** Every pi run was refused with "A secret
  would have reached pi's environment": the proxy address that gives a run its network carried the
  run's token for polvo's tools. Each run's network now has a token of its own, revoked when the run
  ends however it ends, so the proxy variables of an isolated run's environment hold only that
  network token, never the tools token. When pi still refuses a run for this reason, the message
  names the variable, never its value. Security: on earlier versions with isolation on, the runs of
  every other harness had their tools token in those proxy variables; the run user could already
  read the same token from the harness's tools config file, which is unchanged (#485).

## 0.4.0 (2026-12-07)

Two new agent harnesses, crabagent and pi, both off until switched on; crabagent installs from its
page and runs inside polvo's own isolation with its keys kept on the server. The image now carries
a headless browser, review and fix comments are easier to read, and each Sandcrab sandbox's memory
is a setting.

Upgrading from 0.3.0: `sudo polvo upgrade` finds this release by itself. From the Market, update
the Test it live skill (to version 2); a copy you don't update keeps working as it is. There is
one new optional setting, `POLVO_SANDBOX_MEMORY_MB` in the install folder's `.env` (default 2048).
If polvo set your run limit, the upgrade sizes it again, to at most 2 runs at once under the
sandbox; a limit you set by hand in `polvo.env` is kept. The image is about 335 MB larger.

### Server install

- **The memory of each Sandcrab sandbox is a setting.** `POLVO_SANDBOX_MEMORY_MB` in the install
  folder's `.env` (default 2048) is written into the installed `polvo` template by
  `polvo sandbox on`, `polvo sandbox repin` and `polvo upgrade`, so an upgrade keeps it; the
  template's `version` is raised once when the value changes, never on a rerun. The installer's
  low-memory line and the run limit use the same value.
- **At most 2 agent runs at once under the sandbox.** The installer and polvo size `POLVO_MAX_RUNS`
  as the server's memory less Polvo's own limit, divided by the sandbox memory, from 1 to 2 (was
  up to 4). `polvo upgrade` and `polvo sandbox repin` size again a run limit polvo set; one set by
  hand in `polvo.env` is kept.

### Agents

- crabagent, Sandcrab's own coding agent, as a harness plugin (off until switched on).
- pi, the pi coding agent, as a harness plugin (off until switched on): installed from its page,
  with an Anthropic, OpenAI or OpenRouter API key.
- crabagent's billing help now says what is true: an API key is always pay per use, so
  Subscription changes nothing, and the cost is exact only with Anthropic (polvo estimates it for
  OpenRouter, OpenAI and the others).
- crabagent installs from its plugin page: Sandcrab 0.3.0's static Linux build (amd64, arm64),
  checked against pinned archive and binary SHA-256, into `/opt/polvo-harness/crabagent/current`.
- **A headless browser is in the image.** `agent-browser` and its engine, Chrome for Testing's
  `chrome-headless-shell`, with their libraries and fonts, come with the image (about 335 MB more
  on disk), so agents need no download to open a page in a browser. The screenshot step agents
  use to check their own web work comes in a later change.
- `pnpm web:screenshot [route ...]` screenshots the web app in light and dark, wide and narrow
  (1280 and 360 px by default), with `agent-browser`: it starts the mock dev server on a free port of the run, forces the theme,
  and stops the server and the browser when done.
- The bundled "Test it live" skill now has agents check that dark mode really switched (an app's
  stored theme beats `set media dark`), read every screenshot before reporting on it, and close the
  browser when done. "Test it live" is now version 2: update it from the Market.
- **crabagent's OpenRouter, OpenAI and OpenCode keys stay on the server.** Like Anthropic, they
  now go through polvo's model proxy: crabagent gets a token for one run, never the key. An
  OpenAI-compatible server, or a provider on another base URL, cannot go through the proxy and
  is refused where crabagent's tools run in its own process. The model proxy now forwards only
  over https to public addresses.
- **crabagent runs inside polvo's own isolation by default.** Its new default backend starts
  `crabagent acp --host-sandbox` like any other agent CLI, as the space's run user or in the run's
  Sandcrab sandbox, with no `/dev/kvm` or Docker socket. Its commands cannot write the read-only
  git mirrors, what they leave running is stopped with the space's run user or the sandbox, it
  starts with a new empty state root and only a per-run token, and an install with no run user
  refuses it. `libkrun` and `docker` move under Advanced.
- **An independent child on its own computer is told to push and open its pull request.** Its
  task used to end with "do not push and do not open a pull request", which contradicted its lead's
  brief. Now each of the child's runs is told what fits that run: on a computer run, push your own
  branch, open the pull request into the base branch once your checks pass, never merge; on any
  other run (its agent's "Work without asking" off, no egress proxy, after a restart) the old line,
  as its lead proposes the pull request. Its task ends with its report and leaves this to the run.
  Stacked children keep the old line on every run.

### Review loop

- **Review and fix comments are easier to read.** Each finding is its own block: a heading with
  its severity, a line with its category and `file:line`, the explanation, then the suggested fix,
  with a rule between findings and the counts under the summary. Reviewers now write markdown for
  a reader who is not always an engineer: the impact first, code and paths in `backticks`,
  snippets in code blocks, and a `mermaid` diagram where a flow is easier seen than read. A fix
  comment opens with what was added where, then a table of the findings it fixed, their detail
  folded away when there are several. What could ping someone, link an issue, carry HTML or a
  "suggestion" block is still turned into plain text.
- **Reviews and fixes read only the pull request's own change.** When a pull request's branch has
  another branch merged in that its base does not have (a branch into `main` with `dev` merged
  in), that branch's work is no longer in the diff the reviewer and the fixer read, so it gets no
  finding and the fixer leaves it alone. Only work another branch of the repository holds is left
  out: work merged in from a branch only the author has (or a fork's), and a merge-style
  `git pull` of the pull request's own branch, stay in the diff. The review summary may mention
  that merging would bring it into the base. If those branches conflict with the base, or there
  are more than 8, the diff includes them as before and says so.
- **A change to who is allowed to do something always comes to you.** A review finding about a
  permission, owner, role, membership or login check, or a route or action opened to more or fewer
  callers, is now its own category and always a question for you, whatever label the reviewer
  gave it: it is never fixed on its own. The review's message says how many were sent to you.
- **The reviewer and the fixer know what a pull request is for.** Both are now given the
  repository's `AGENTS.md` as its base branch has it (never the pull request's own version) and
  the issues the description links with "Closes #n", "Fixes #n", "Resolves #n" or "Part of #n",
  as data. An issue written by someone outside the repository is not shown, and only comments by
  people inside the repository (and those listed in Who may answer) are given.

### Work loop

- **The awaiting-owner cap counts every pull request an agent opened.** `work_status` now counts
  pull request proposals waiting on your approval, and every open pull request the space's agents
  opened (with `gh pr create` too, after the child is closed or the review loop pushed a fix to
  it) until it is merged or closed, each once. Drafts are left out, and so are your own pull
  requests when the GitHub plugin uses your token, and those of a repository it no longer polls.

### Fixes

- **The isolation self-test no longer stops a server whose kernel has tunnel modules loaded.** Its
  sandbox network line now accepts the kernel's fallback devices (`tunl0`, `gre0`, `sit0`…) in a
  step's namespace when each is down and has no address; anything up or addressed still fails.

## 0.3.0 (2026-12-06)

Any agent can be the main agent, each chat picks its model, folders and target branches under the
composer, "/" offers the agent's skills, routine steps can post in a chat you pick, and the review
loop can be limited to labelled pull requests and refuses fixes that remove tests or permission
checks.

Upgrading from 0.2.2: `sudo polvo upgrade` finds this release by itself. From the Market, update
the three ready-made GitHub automations (to versions 4, 4 and 7), the Run the work loop skill (to
version 9), the ready-made routines you added (Work loop, Morning brief, Morning summary, Plan my
day, Weekly memory tidy) and the bundled agents; copies you don't update keep working as they are.
There is one new optional setting, **Only pull requests labelled** under a repository's Advanced
on the GitHub screen (empty reviews every pull request, as before), and one new optional
environment variable, `POLVO_PROTECTED_BRANCHES`, which adds branches the push guard refuses. The
first poll after the upgrade reads each repository's
open pull requests in full, once.

### Routines

- **An agent step can post in a chat you pick, not only the main chat.** "Where the conversation
  goes" has a third choice, _Another chat of mine with this agent_, with a picker of that agent's
  open chats. Each run posts its turn there, in that chat's workspace and branch, waits while the
  chat is busy, and pushes as a step in the main chat does. Make a chat called "Work loop" and
  pick it in the Work loop and Morning brief steps to keep the main chat for talking. A chat that
  was deleted or archived fails the step with a message, and the step never falls back to the
  main chat. Steps that post in the main chat or in their own conversation are unchanged.

- **Ready-made routines ask your main agent, whoever it is.** Work loop, Morning brief, Morning
  summary, Plan my day and Weekly memory tidy ask "the main agent" by reference: making another
  agent the main agent moves them with no edit, and the agent picker offers "Main agent (its name)"
  first. Adding one installs no second Ori when your space has a main agent; it gives the main
  agent the routine's skills. A space with none gets the bundled main agent once. A copy added
  before shows an update; taking it moves the copy to the reference.

### Review loop

- **A fix that removes a test or a permission check is not delivered.** Before its checks run,
  the fixer's commit is read: a deleted test file, a removed or skipped test, fewer assertions, or
  a removed permission, owner, role or login check (such as `requireSpaceOwner(...)`) sends the
  fix back for another try, told what it removed. On the last try nothing is pushed, landed or
  opened; the entry says why, and one comment on the pull request names the files. The fix
  prompt now forbids both for every scope.

- **Auto review can act only on pull requests with a label.** Under a repository's Advanced on
  the GitHub screen, **Only pull requests labelled** takes one label, such as `auto-review`. The
  review loop then reviews, fixes, watches CI and reads answers only on pull requests that carry
  it, in any letter case; the others get nothing. Labelling a pull request later starts its
  review on the next poll, and taking the label off stops new work on it. Empty, the default,
  reviews every pull request as before. Try again on the Review page ignores the label. The three
  ready-made GitHub automations move to versions 4, 4 and 7; one installed earlier takes the
  setting the first time the repository's settings are saved, and its Update, the update preview
  and Reset work with no label until then. The upgrade reads every repository's open pull
  requests in full once, so labels already on GitHub count from the first poll.

- **What the review loop writes on GitHub no longer names Polvo.** Reviews are headed
  `### [auto-review]` and fixes `### [auto-fix]`; a stop reads `### [auto-fix] stopped`, a wait
  for CI `### [auto-fix] waiting for CI`. The fix pull request's title and commit subject are
  `[auto-fix] findings in #<pr>`, the commit trailer is `Auto-Run:`, footers say "an automated
  reviewer" or "an automated fixer", a recommended option says "recommended", and an answer given
  on the Review page is posted as "Answer from the owner: …". Comments and fix commits made
  before this are still recognised: the hidden markers did not change, and the old `Polvo-Run:`
  trailer is still read. Fix branches keep their `polvo/fix-…` names.

### Server install

- **`polvo upgrade <version>` finds the digest by itself.** `sudo polvo upgrade 0.2.0-rc.1` now
  reads that release's `install.sh`, without running it, and takes the image digest from there,
  checked the same way as `polvo upgrade` with no version. Moving to a given release, such as a
  release candidate, is one command; `--digest sha256:...` from the release notes still works.
- **A digest `polvo upgrade` reads must be the one the release it installs carries.** With no
  `--digest` (a given version, or the newest), the installer now compares the digest read before
  the upgrade with the one in the release's `install.sh` it downloads and checks (checksums and,
  with `gh`, the signature), and installs nothing when they differ, naming both.
- **Backups leave out the pull-request review caches.** `polvo backup` no longer archives
  `untrusted-cache/` in the data folder: the read-only copies of pull requests that reviews keep
  between runs, which can reach gigabytes. A restore has none, and the next review builds its own.

### Voice calls

- **A call from a chat knows that chat.** The agent you call from a chat now starts with the chat's
  summary, when it has one, and its newest messages, the last one set apart, read once when the
  call starts (about 6,000 characters at most, masked like its memory). It uses them when you refer
  to the chat and does not recite them unasked. A call placed outside a chat is unchanged. This
  text goes to OpenRouter with each turn of the call, after redaction.

### Chat

- **Each chat picks its model, folders and target branches under the composer.** The strip under
  the composer shows the chat's model, its folders (`polvo-bot +2`), how many are behind and the
  uncommitted changes. Clicking it opens a panel (a sheet on a phone) to pick the program and
  model, across harnesses or Auto, and up to 1 + 4 folders, each with the branch its `agent/`
  branch is cut from, syncs from, counts behind against and opens pull requests into; a branch the
  folder doesn't have is refused. A pick stays with the chat and goes with the next message.
  Changing the program, the model or the folder the chat starts in asks first, then continues the
  same chat from the old agent's hand-over note, and a divider says so. "Thinks with" and "Works
  in" leave the ⋯ menu. A chat with no pick works as before.
- **The helpers strip shows only open helpers, with their faces.** Closed helpers no longer count
  or list above the composer, and the strip hides when none is open. Each count shows its agents'
  faces (up to 3, then "+N"; on a phone, faces and numbers only).
- **"/" in the composer offers the agent's skills.** After the built-in commands, the list shows
  the chat agent's skills, each with its name and description; typing narrows it (`/rev` picks
  `/review`), and a typed skill is marked as a command. On Claude Code, a message that starts with
  one of the run's skills loads that skill.

### Agents

- **Any agent can be the main agent.** In an agent's editor, under Advanced, the main agent is
  marked, and any other saved agent you chat with has **Make main agent**: after a confirmation it
  becomes the agent routines and channels ask, Can lead turns on and it gets the main agent's
  skills. The agent that was main before keeps its skills and settings. A space set up before this
  keeps its main agent with no change: the oldest agent that can lead and that you chat with.
  Messages from Slack with no answering agent set, the lines drawn to a plugin's agents (GitHub's
  Ayan and Vero), the agent a routine you add asks (no second Ori is added beside your main agent)
  and the main agent's face in the app now all follow this one setting, also for a main agent you
  made by hand. Routines already added keep the agent they were added with. An agent with direct
  chat off is never the main agent: turning it off on the main agent hands the role to the oldest
  agent that can lead and that you chat with.
- **The bundled agents' instructions are about a fifth shorter, with the same rules.** Each
  agent keeps its voice, hard rules and hand-offs, and leaves procedure to its skills, so every
  turn costs fewer tokens. Update the agents from the Market to get the new versions.
- **The main agent's guide to leading children is about a third shorter, with the same rules.**
  Lines the tools already say are gone; it applies with no update.

### Work loop

- **You choose how many issues the loop readies a day.** The `work-loop.md` settings note takes a
  `Specs per day: <n>` line, 0 to 6, beside `Builds per round`; with no line it stays 3. Specs
  still count toward the routine's daily child limit. The note's template and the first-goals
  chat now write both lines. "Run the work loop" is now version 9: update it from the Market.

### Fixes

- **A long hand-off on Claude Code no longer loses its helper.** A `delegate` call is now answered
  with a handle to wait on after 4 minutes instead of 10: Claude Code gave up on a call that was
  silent for 5 minutes, so the lead got no handle, ended its turn, and the helper was stopped half
  done. A card asking the owner to allow one of Claude Code's own tools (a shell command, a file
  edit) now lasts at most 4 minutes too. When a helper is stopped because its lead's run ended,
  the chat says why.
- **An agent's push to `dev` is refused.** The push guard on an agent's computer now refuses a
  push to `dev`, `develop` and `development` as well as the default branch, the base branch,
  `main` and `master`, also a plain `git push` from a branch that tracks `origin/dev`.
  `POLVO_PROTECTED_BRANCHES` (names split on spaces, commas or newlines) adds more branches; it
  never removes one.
- **A fix that landed is reported as landed even when its push errored afterwards.** When the
  push of a fix onto a pull request's branch failed after GitHub had taken the commit (a lost
  response, a timeout), the run said it stopped: it posted a stop comment, labelled the pull
  request `needs-human` and recorded no landed fix. The branch is now read after such an error:
  when its head is the fix commit, the fix is recorded as landed, nothing says it stopped, and the
  re-review can say Ready to merge.
- **A pull request proposal whose branch moved on GitHub no longer fails the same way on every
  Retry.** When GitHub refuses the push because its branch there has commits the chat's branch
  does not (not a fast-forward), the proposal says so in plain words and names a new branch:
  **Retry** sends the same commit there and opens the pull request from it, or **Reject** clears
  it. When that commit is already in a merged pull request of the branch, the proposal reads
  "Already landed in #N" and nothing waits on you. A proposal whose card cannot be read still has
  **Reject** on the Review page.
- **Only the space's owner can change GitHub.** Like dismissing a review item, every GitHub action
  that changes something is now the owner's: setting or removing the GitHub token, a repository's
  settings, pausing a repository or all of GitHub, resetting a repository's automation, answering
  a bot's question, posting an answer again, **Try again** on the Review page (running a review
  again), and saving the GitHub plugin's settings on the Plugins page (`PATCH
  /api/plugins/github`: its token, its pause and its switch), and changing or deleting the GitHub
  token from Settings › Logins (`PATCH` and `DELETE /api/credentials/:id`: its secret, the hosts
  it may go to, its name). Any other member is refused with a
  message that names the action ("Only the space's owner can run a review again.") and nothing
  changes; before, a member could do each of these.
- **The `needs-human` label comes off when the review loop says "Ready to merge".** Before, a pull request the loop had stopped on, escalated or asked about kept the `needs-human` label after a later commit was fixed and reported ready. Only `needs-human` comes off: a custom label set on the escalate node stays. A failed removal is logged and does not change the result.
- **The Review page no longer asks for a pull request a child already opened.** An independent
  child that opens its pull request itself (with `gh` on the agent's computer) now moves to
  `pr_open` with its link as soon as the work watcher sees it, so "Ask for its pull request" goes
  away and the lead is told. Once that pull request is merged the child closes by itself (its
  branch stays); closed without merging, it stays open for its lead. Entries left from before go at
  the next start.
- **Claude Code's skills folder is kept and shared instead of written for every run.** The skills
  plugin now lives at `claude/skills/<hash>` in the space's state folder, named for its files, as
  Codex and Antigravity skills already do: runs with the same skills use the same folder, and the
  `--plugin-dir` path stays the same between them. Folders unused for 7 days are removed, so a
  run that died with the server no longer leaves its folder behind. The old `claude/run-skills`
  folder is removed by the first run with skills.

## 0.2.2 (2026-12-03)

Skills on Claude Code can read the files they bundle again.

Upgrading from 0.2.1: `sudo polvo upgrade` finds this release by itself. There are no new settings or environment variables.

### Fixes

- **Skills on Claude Code can read their own files.** A run on Claude Code was refused when it
  read the files a skill bundles (`references/` and the like), because the skills sat in the run
  folder, which is closed to reads. A run's skills now live in the space's harness state folder,
  readable and never writable by the run, and are removed when the run ends; the run folder (its
  settings, polvo's tool token) stays closed as before. Every bundled skill with reference files,
  the Work loop among them, needed this.
- **The Work loop no longer misreads a fine-grained token as no access.** It checks access by
  asking for the board itself (`gh project view`), never from `gh api user/orgs` or an
  unscoped `gh repo list`, which come back empty for such a token even when the board is
  readable. Update the Run the work loop skill from the Market to get it.
- **The Work loop stays quiet while your main agent can't lead.** With Can lead off, the agent has
  no tools to start work, yet every idle hour woke it to say so. Its work status step now has
  `requireLead: true`: while the agent it wakes can't lead, the hour ends there, with no message
  and no push. The routine's page says "<agent> can't lead yet" above the goals, with a button to
  that agent's settings, and so does the toast when you switch the routine on. Update the Work
  loop and the Run the work loop skill from the Market to get it; an older copy keeps working as
  before.
- **The Work loop's page says when the agent it asks is gone.** With the lead check on, a Work
  loop whose agent was deleted, or that still names the Market's key for it (`core/lead`), ended
  every hour quietly while its page showed nothing. The page now says "The agent this routine asks
  is gone", with a button that opens the routine's editor on the step that asks it, and its chat
  row says runs post nothing until you choose one.
- **Editing an agent saves even when another agent has its name.** The editor refused every
  change to an agent ("You already have an agent with that name") when a second agent shared its
  name, even with the name untouched. Keeping an agent's own name is never refused now; renaming
  it onto another agent's name still is.
- **The Market no longer adds a second agent with a name you have.** A routine that brings the
  main agent (Work loop, Morning brief and the rest) added a second "Ori" beside your own when
  your main agent was not the Market's copy. A bundled agent whose name is taken now gets the
  next free one ("Ori 2"), shown in what the install added.
- **The Market's main agent installs with Can lead on**, which the Work loop needs. Only a new
  install: updating an installed copy leaves your Can lead setting as it is.

## 0.2.1 (2026-12-03)

The work loop runs on your goals: it waits until you set them with your main agent, builds what fits them first, and stays quiet when there is nothing to do.

Upgrading from 0.2.0: `sudo polvo upgrade` finds this release by itself. Installed Work loop and Morning brief copies keep working as they are; update them from the Market to get the goals behaviour. There are no new settings or environment variables.

### Work loop

- **Your goals are the sprint.** The work loop builds issues that fit your goals first, then by
  Priority; issues that fit no goal still get built, after those. It readies three Backlog issues
  a day instead of two.
- **Each goal says when it is done**, as something GitHub can answer: "milestone v0.3.0 has no
  open issues", "#152 closed", "every issue labelled X closed". The `work-loop.md` template shows
  the format.
- **The morning brief checks your goals.** It says which goals look done and why, and when no
  Ready or Backlog issue fits any goal. Once every goal looks done, it opens by asking to re-plan,
  and the loop builds by Priority alone until you do.
- **Re-planning is a chat with your main agent.** It proposes the next goals from your board and
  milestones, agrees them with you, proposes Priority changes and which Backlog issues to make
  Ready and applies only what you agree to, and only then writes the new goals into
  `work-loop.md`. The loop's rounds and the brief never change your goals.
- **No goals, no work, no noise.** Until you and your main agent agree on goals, the work loop
  starts nothing and wakes no one: it checks quietly each hour. The morning brief opens by
  offering to set them.
- **Your goals on the routine's page.** The Work loop's page lists its goals, read-only, with
  "Re-plan with <agent>", or says there are none yet with "Set goals with <agent>". Both open your
  chat with a draft; nothing is sent until you send it. Switching the loop on without goals says
  so, and suggests the Morning brief when it is off.
- **Quieter rounds.** A step that asks an agent in your chat has a new "Notify me when it is
  done" switch (`notify`), on unless you turn it off. The Work loop has it off, so a round that
  ends well no longer pushes to your phone; the Morning brief, and routines you installed before,
  still push. Failures and limits always push. An hour the loop starts nothing leaves no message
  and no unread in its chat, only a row in its run history; this holds for any automation whose
  run only read tools and branched to nothing; a run whose tool wrote something gets its
  message. The routine's prompt in your chat shows as one line until Show all, and an empty round
  answers in one line.
- **Goals are read the way you write them.** `## Goals`, `## Goals for December`, `**Goals**`,
  `Sprint goals`, bullets or numbers, links and `<` in a goal: all count. Sub-steps under a goal,
  and goals in a code block, are not goals.

### Look

- A delete confirmation for an automation, agent or skill with a long name stays inside the
  dialog on a phone: the button's label ends in "…" and the title wraps.

### Agents

- Leaving the agent editor right after typing in long instructions (over 8,000 characters), with
  a back swipe for example, still asks "Leave without saving?" instead of dropping the last few
  keys (#166).

### Security

- The web app uses react-router 7.18.7, which fixes two high advisories in 7.18.4
  (GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj). Both are in server rendering and turbo-stream
  paths the single-page app doesn't use (#164).

## 0.2.0 (2026-12-03)

Agents that keep working on their own, a core team out of the box, simpler setup and settings, and
one drawing engine for every agent.

Upgrading from 0.1.0: `sudo polvo upgrade` finds this release by itself, takes a backup first and
runs the migrations at the first start. There are no new settings or environment variables.

### Work loop

- **Work loop and Morning brief** are new routines in the Market, with the `core/work-loop`
  skill. Once switched on, the main agent checks the team's GitHub project board every hour
  within its active hours and starts the next batch of work, up to a daily limit. Each morning
  it sends a brief of what moved, what is blocked and what waits on you. Both need the GitHub
  plugin, a main agent with **Can lead** on, and a `work-loop.md` note in shared memory. Nothing
  runs until you add and switch them on.
- **`work_status`** lets a routine or a lead read, before it starts a batch: whether the team is
  idle, the active hours, the day's child count against its cap, and how much waits on you.
- **Agents can keep an organization's GitHub project board** from a computer run: read it, add
  items and set fields. The `gh` shim refuses to delete, close or unlink a board or to delete a
  field. The token guide adds Organization > Projects and Actions (read and write); a token
  without them still works for everything else.
- **`prompt_agent` waits for a busy chat** instead of failing; the run says "Waiting for the
  chat to be free."

### Team

- **A core team on new installs:** Ori is the main agent, with Mila (research and docs), Iza
  (architecture), Ayan (building), Vero (review), Pixel (design), Pena (writing) and others, each with
  the skills it works with (Catch me up, Comms craft, Live QA and others). Spaces made before
  0.2.0 keep their agents and names.
- **Bundled skills ship the files next to their `SKILL.md`**, such as `references/`.
- **Checks run in batches.** The bundled builder and reviewer skills and the lead's guide run
  narrow tests while working and the project's checks once at the end of an implementation, fix
  every failure in one batch, then check once more. A reviewer reads that last run instead of
  running everything again. A child that opens its own pull request is checked once before it.

### Setup and settings

- **Setup is two screens** (#155): who you are, then your main agent. Then one step connects a
  program (Claude Code: install it, then sign in with your Claude account or paste a key) and you
  say hi. "Do this later" skips it. The space is named "<your name>'s space".
- **Settings has four groups**: you and your space, Basics (AI connection, Spending,
  Notifications, General), Your team, and Connections. Options most people never change sit
  under one **Advanced** section per screen, which counts what you changed; a risky setting that
  is on stays named outside it. Budget is now **Spending**, shown per month. Settings > About is
  under **Your account**. Old addresses still open the right screen.
- **The server install's claim link carries the setup code** (`/welcome#code=…`) and fills it in.
  The part after `#` never reaches the server or a proxy log, and the page removes it from the
  address. The code is printed only to a terminal.
- **Polvo is the host**, and the main agent is a character of its own: Ori on a new install.

### Agents

- **Instructions are edited formatted.** The agent editor's Instructions field shows headings,
  lists, links and code as they read, with a small toolbar, and scrolls inside its own box.
  It keeps your text exactly as written; anything it could not save back unchanged opens as
  plain text, with a note saying so.
- **A long choice no longer widens the page**: a long label in a dropdown, such as an ElevenLabs
  voice name, is cut short in the field and wraps in the list.

### Chat

- **A cleared chat starts at the top.** After `/clear` on a phone, "Earlier messages hidden" sits
  at the top with the hello under it, with no empty band above, and the chat scrolls only as far
  as what it holds. A short chat is as tall as its messages. A chat cleared on another device
  opens at its end, and "Jump to latest" no longer lingers after clearing or sending.
- **Long starter messages wrap** in an empty chat (#154), and a wide code block in a list no
  longer widens the whole reply.

### Review

- **Every GitHub item in Review can be settled there.** Any GitHub item waiting on you, besides a
  question, has a Dismiss button that keeps it off the queue until a new run on the pull request. A
  stopped loop (a failed run such as "That agent does not exist." too), a fix that failed its
  checks, used fix rounds and a base conflict also have "Try again" (was "Review again", only for
  reviews skipped for a limit), which runs the automation whose run stopped when it is still on.

### Runs

- **A run may last up to 2 hours and 320 turns** (was 30 minutes and 80 turns) before it stops
  with "Stopped: it took too long" or at its turn limit. The idle limit is unchanged: a run with
  nothing happening for 5 minutes still stops. A harness plugin's "Subscription: longest run, in
  minutes" saved at 30 and "Subscription: most turns per run" saved at 80 (the old defaults) become
  120 and 320 on upgrade; other values are kept. A single run can therefore cost more than
  before.

### Look

- **Every agent is a blob** (#137): Polvo and every agent are drawn by one engine as a body grown
  from the agent's seed, with small nubs for tentacles, the face kept clear in the middle, and now
  and then a second colour or a face quirk. The bundled team keeps its crayons and accessories.
  The favicon and the install icons are drawn from the same engine
  (`node scripts/app-icons.mjs`).

- **The Portrait style is gone.** The agent editor no longer has **Drawn as**, and the voice
  section is **Its voice** again. An agent saved as Portrait (`character_style` `dither`) keeps
  that value and is drawn as the octopus everywhere, the call screen included. The 3D bust, its
  MakeHuman-derived mesh (about 2 MB) and its mesh tools are removed from `packages/character`.

### Contributors

- `AGENTS.md` and the docs describe batched checks on a check host. A spike on jcode as a harness
  is in `docs/plans/jcode-harness-spike.md`.
- Fixed: the antigravity plugin's test for a stopped call, and the landing page's scene tests,
  which now hold animation frames while their clock is fake.

## 0.1.0 (2026-12-02)

The first final release. Everything in 0.1.0-rc.1, rc.2 and rc.3 below, plus:

### Server install

- **`polvo restore` of a SQLite backup works** (#83), including the backup `polvo upgrade` takes
  first. The copy is now staged in its own folder on the data volume (owned by the API user, mode
  0700, whatever modes the archive declares), which the one-off container no longer wipes before
  `db-restore` reads it, and it is removed when the restore ends or is interrupted.
- **Restore orders versions as `polvo` does:** a backup made by a newer version, a newer release
  candidate included (rc.10 is newer than rc.2, 0.1.0 is newer than any 0.1.0 candidate), is
  refused.
- **Wording:** the "still starting" note during a long start reads as one full sentence.

### Docs

- The install guide no longer says only release candidates exist; the one-line install command
  fetches this release.

## 0.1.0-rc.3 (2026-12-02)

### Server install

- **`Continue without the sandbox?` now defaults to no** (`[y/N]`). After `--sandbox yes`, when the
  sandbox cannot be turned on, Enter or no answer leaves Polvo on `users` isolation and the
  installer exits 7; only `y` or `yes` gives exit 0. `--yes` still does not answer it. This holds
  until a dedicated no-sandbox mode exists.

### Security

- **The app sends security headers on every response**, API and web app alike, behind any proxy:
  `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` (no site can
  frame the app to clickjack you), `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: same-origin`. `Strict-Transport-Security: max-age=31536000` goes out only
  when `POLVO_PUBLIC_URL` is https on a public name, to requests for that name: never on an IP
  address, a single-label name or a `.lan`, `.local`, `.home.arpa`, `.internal` or `.localhost`
  one, and not when `POLVO_PAGES_URL` is plain http on the same name.

### Docs

- **Install guide:** DNS records (A, and AAAA only when the server serves IPv6), opening ports
  80 and 443, the tested Caddy recipe, installing a release candidate, and new troubleshooting
  rows from the live tests of rc.1 and rc.2.
- **New:** [testing-installs.md](docs/testing-installs.md) (a throwaway QEMU lab,
  `deploy/vm-lab/vm`, the test matrix and its gotchas) and [releasing.md](docs/releasing.md).

## 0.1.0-rc.2 (2026-12-02)

### Server install fixes (the live test of 0.1.0-rc.1)

- **The sandbox turns on, and harness CLIs install, on a server install.** `/opt/polvo-harness`
  stayed root's, so polvo could not write it: `polvo sandbox on` failed (`EACCES` on
  `polvo-site`) and the default install fell back to `users`. The container's entrypoint now gives
  a root-owned harness folder to polvo at every start, which also repairs an rc.1 install at its
  next start. `polvo verify` ends with a `Harness folder:` line in every isolation mode and fails
  when polvo cannot write it.
- **Ubuntu's own `gh` no longer stops the install.** A `gh` older than 2.49 (Ubuntu 24.04 ships
  2.45) has no `gh attestation`: the signature check is skipped with one NOT verified line and the
  files are still checked against the sums built into `install.sh` and `SHA256SUMS`. A `gh` that
  has the command and fails to verify still stops the install; its message no longer suggests
  `gh auth login`.
- **A foreign `/opt/polvo`** (not empty, not a polvo install) is refused with exit 6 before any
  question or change, as the data folders are, and without suggesting `--dir`.
- **`polvo upgrade` on a release candidate** looks at every published release, pre-releases
  included (GitHub's `latest` skips them; `POLVO_RELEASE_LIST_URL` for a mirror), and says so,
  exit 0, when nothing newer is out. `polvo upgrade <the installed version>` without `--digest`
  does nothing instead of a whole upgrade onto itself.
- **An install as a user Docker refuses** (not in the `docker` group) says that and how to get
  access, instead of "Docker is not running".
- **Enter at the runtime question** takes the suggested runtime it names. On Linux get-docker
  still asks before it runs Docker's script with sudo; on macOS Enter installs with Homebrew.
- **A slow first start** (migrations on a weak or emulated host) gets 10 minutes before its health
  checks count (`POLVO_START_PERIOD` in `.env`), and polvo prints a "still starting" line every
  minute while it waits. The line stops with polvo, also on Ctrl-C.
- `polvo restore` of a SQLite backup still fails (#83); not part of this candidate.

## 0.1.0-rc.1 (2026-12-01)

### Install on a server, with a Sandcrab sandbox per agent run (#73)

- **One command, as root on Linux**, installs Polvo as the server's service:
  `curl -fsSL https://github.com/polvera-org/polvo-bot/releases/latest/download/install.sh | sudo bash`.
  Three questions (the URL, the pages URL, the sandbox), one summary and one `Go ahead?`; with no
  terminal, the defaults and the flags `--public-url`, `--pages-url` and `--sandbox`. The install
  is `/opt/polvo`, the command is linked as `/usr/local/bin/polvo`, and the data is in the host
  folders `/var/lib/polvo` and `/opt/polvo-harness`, on SQLite. Polvo still listens on
  `127.0.0.1` only: the reverse proxy (Caddy, nginx) or Tailscale is yours to set up. It ends with
  a warning until Polvo is claimed, the claim URL, the setup code (only when the output and the
  errors both go to a terminal, never into a kept log) and the next steps. Web Push keys are made
  once when the URL is `https://`. A second run repairs, applies a changed flag, or upgrades to a
  newer release; an older one is refused, release candidates in their order (`0.2.0-rc.1` <
  `0.2.0-rc.2` < `0.2.0`). A repair on `users` where the server supports the sandbox says, in one
  line, that `sudo polvo sandbox on` turns it on. Exit 7: Polvo runs on `users` although
  `--sandbox yes` asked for the sandbox (only a yes typed on a terminal accepts that, never
  `--yes`); exit 5 stays "the wall check failed, the stack was stopped". The guide:
  [docs/install.md](docs/install.md).
  An install as yourself (`~/.polvo`) works as before; the server flags are refused there.
- **`polvo sandbox check|on|off|repin|status`** on a server install: `on` installs Sandcrab at the
  release's pin (the archive by sha256, the template image by digest), starts `sandcrab-server`,
  switches Polvo to `POLVO_ISOLATION=sandcrab`, restarts it and checks it; any failure goes back to
  `users` and says which step failed. When `users` fails too, it is never reported as a fallback:
  a wall check that fails stops the stack (exit 5), and the installer fails rather than print its
  final block. `on`, `off` and a fallback size the number of runs at once (`POLVO_MAX_RUNS`) again
  for the isolation, unless it was set by hand. The installer turns it on by default where the server
  supports it: x86_64, glibc 2.39 or newer, systemd, rootful Docker, cgroup v2, about 4 GB of
  memory or more (the line is 3.5 GiB as the kernel reports it). arm64 servers run `users`.
  `polvo uninstall` removes a Sandcrab that Polvo installed, and no other; on a server install it
  asks nothing about data volumes (there are none) and names the host folders and the command's
  link to remove by hand.
- **`polvo upgrade` with no version** takes the newest published release, pinned by the digest in
  that release's `install.sh`. With the sandbox on, an upgrade or a rollback brings Sandcrab and
  the template to the release's pins (Sandcrab is never downgraded). When that fails, the upgrade
  still finishes, on `users`, with a warning and exit 0: check `polvo sandbox status`. A rollback
  keeps the isolation of now: a sandbox turned on or off since the upgrade stays so.
- **The sandbox template image in each release**: `image.yml` builds the `base` stage for
  `linux/amd64`, pushes `ghcr.io/polvera-org/polvo-isolation` by digest and tests it before the
  release is drafted. A release's `install.sh` carries that digest and the Sandcrab pin
  (`deploy/sandcrab/sandcrab.pin`: Sandcrab 0.1.0 and its archive's sha256), and the release
  ships the four Sandcrab files (sixteen files in `SHA256SUMS`). A version with a pre-release part
  (`0.2.0-rc.1`) is drafted as a pre-release, so `latest` never serves it.
- **Sandcrab 0.1.0**: the service files in [deploy/sandcrab](deploy/sandcrab/README.md) follow
  Sandcrab's first release instead of a build from source, and the vendored SDK was checked to
  match it (server API 1.0).
- **Not published yet**, so the command fails until the first release with it. The server install
  and `polvo sandbox` have run against stubs only, not on a real server yet.

### GitHub: input from outside the repository is not the owner's (#116)

- **Comments in a review**: Wren reads only comments by the pull request's author, the bot
  account, the accounts in **Who may answer**, and accounts GitHub labels `OWNER`, `MEMBER` or
  `COLLABORATOR`. A stranger's comment no longer reaches the review, so it cannot steer a finding
  a fix then acts on. The review step gets the list in a new version of each GitHub automation
  ("Review and fix issues" 6, the other two 3): take the update in Automations.
- **Who may answer, left empty**, no longer means anyone: whoever GitHub lets resolve the thread
  answers, and only their comments, the pull request author's and those of the repository's
  owners, members and collaborators are read. A listed set of accounts works as before.
- **A member whose organisation membership is private** can read as `CONTRIBUTOR` to the bot's
  token; list them in **Who may answer**, with everyone else whose answers should count, so their
  comments count in answers and in reviews.
- **Branch names in the review prompt** are inside the untrusted data block, capped at 255
  characters: a fork's author chooses its head branch's name.
- **Your own pull request from a personal fork** is now treated as a fork, so it is skipped by
  default. Open it from a branch of the repository, or set the trigger to review forks.
- **Pull requests from forks are skipped by default.** The trigger has a new setting, **Pull
  requests from forks**: *Skip* or *Review*. Reviewed forks count against a daily limit of their
  own (3 by default, `forkReviewsPerDay` on the review step), never the owner's reviews a day; at
  that limit they are skipped quietly. Automations already installed skip forks with no edit.
  Database: `gh_daily.fork_reviews` (tenant 0031, space 0007).
- **No symbolic links in a review's folder**: each link a pull request adds is checked out as a
  small file holding its target; the diff still shows the link.

### Redaction: polvo's own settings are not secrets

- **The word "container" is no longer masked** in the workspace container, and `page_deploy`
  accepts pages that use a `Section` again (its class `polvo-site-container` read as a secret).
  The redactor took the value of every unknown env name of 8 characters or more as a secret,
  `POLVO_WORKSPACE=container` included. polvo's own settings are now listed once, each `plain` or
  `secret` (`POLVO_SETTINGS`, `packages/engine/src/redact/sources.ts`); a plain value is not
  masked, a password inside a plain URL still is, and keys, tokens and database URLs are masked
  as before. A test reads the entrypoint, the compose files and `env.example` and fails on a
  setting with no decision or a plain value that would be masked.
- **Ordinary words in a checkout's `.env` files are no longer masked** when their name is a known
  safe one (`NODE_ENV=development`, `HOST=localhost`, `APP_ENV=production`, ports, log levels,
  regions; the list is `BENIGN_NAME` in the same file); keys, passwords and URL passwords in the
  same files are masked as before.

### The chat: tool calls as rows in the turn

- **Each tool call is a row of the agent's turn**, in order with its words, never under a
  dropdown: an icon for the kind of work (terminal, edit, read, search, web, skill, app tool,
  other), plain words on one line, and on the right how long it took or `+4 −3` for an edit.
  Running rows are sky with their time ticking; a failed row says "Didn't work" and why; the call
  that waits for your OK wears the lime pill. Finished turns keep their rows; a tap opens the
  details. A helper's run, opened from its hand-off line, has the same rows.
- **A terminal call's details**: the real command laid out one statement per line (Copy gives it
  exactly as it ran), the last 4 KB of its output opened at its end, then one line of facts (Done
  or Didn't work, how long, where, "Allowed without asking" when the host allowed it, the tool's
  own name). "Exit N" shows only when a transport reports an exit code; none does yet.
- **An edit's details**: one diff box per file, without line numbers; long lines scroll sideways
  inside the box. A sensitive file says "Contents not shown".
- **Four or more finished calls in a row** with nothing between them fold into one line ("Read 5
  files, searched twice, ran 2 commands · 10 steps"). While the agent works the newest three stay
  rows. A failure or a question for you never folds.
- **The activity line is gone.** While the agent works, its running row says what it is doing; a
  run waiting for a slot still says "Queued, 2 ahead" at the foot. A finished turn ends with a
  receipt ("✓ Worked 11s · 00:56") that opens the time, rounds, cost and the Network section.
- **ACP calls show their command.** A new run event, `tool.updated`, carries what a call learns
  after it starts, so a call over ACP no longer shows its input as `{}`. Tool events carry a `kind` set by the transport, an edit's diff and a terminal
  call's output. The engine's run log bounds them for every harness: text is redacted before it is
  cut, a diff keeps its changed lines plus 3 of context (24 000 characters a side, 64 000 a call),
  and output is kept for terminal calls only, as its last 4 096 characters. A sensitive file's
  content and a sensitive call's output are never stored, nor the output of a command that names a
  sensitive file (`cat ~/.aws/credentials`). The "allowed without asking" notice names
  its call (`toolCallId`), so it folds into that call's row instead of a second row. Runs stored
  before this show as rows too, worded by the tool's name.
- **New in `@polvo/ui`**: `ToolRow` and `ToolRows`, `CodeBlock`, `Diff` with `DiffCounts` and
  `FilePath`, `StatusPill` `size="xs"`, and the tokens `--polvo-diff-add-bg` and
  `--polvo-diff-del-bg`.

### Voice: dictation and calls with an agent (new, off by default)

- **The Voice calls plugin** (`elevenlabs`), off until you switch it on, with your ElevenLabs API
  key. The owner's first real calls (2026-11-27 and 28) worked for dictation, connecting, turns,
  hand-offs, `show_page`, the hang-up card, microphone mute, interrupting and web search; the rest
  ran against a fake ElevenLabs only. [docs/voice.md](docs/voice.md)
- **Dictation.** The message box's microphone records, and when you stop, the words land in the box
  for you to edit and send. One upload per recording, language detected, up to 10 MB or 5 minutes;
  the audio is not stored. `GET`/`POST /api/dictation`. Without the plugin the button says so and
  links to its settings, in place of "coming soon".
- **Calls.** A Call button in an agent's chat. ElevenLabs does speech and turn-taking and calls
  Polvo for every reply; a small fast model in the plugin (the talker, through the host's new
  `FastModel` service on your OpenRouter key) answers, puts pages and links on screen, looks things
  up with the agent's `read` tools, and hands real work to the agent's own harness (`ask_agent`) as
  a run under the call. Approvals from that work show on the call screen, also those asked by an
  agent it delegated to, which the agent names on the call. The call screen lists the agents at
  work in one flat list of closed rows (avatar, name, its last action or how it ended): the agent's
  own row for each hand-off, steps aside while an agent it handed the work on to is working, and that
  agent's row right after it, which opens to its whole run. A finished row leaves after a minute on
  screen; a delegate's stays in the transcript.
  That stays on the owner's screen and never reaches the voice model.
- **Stopping work from a call.** The talker has `stop_work`: when you say stop, cancel or never
  mind, or correct what you asked, it stops the hand-off (by its short id, its title, or the only
  one running) through the same cancel as the app's Stop, with whatever it handed on to other
  agents, and hands it off again if you corrected it. Stopped work shows "Stopped before it
  finished." and is never announced as finished or failed. **Ending a call stops its hand-offs
  still running** (every way a call ends; finished work untouched; the hang-up waits at most 5 s);
  the write-up and what the agent reads after say "stopped when the call ended, not finished". A
  call's task, and its card, can now be `stopped`; a cancelled hand-off used to read as failed. Hang-up posts the
  transcript in the chat as a call card ("The summary", below). A **Calls with <agent>** list in
  the chat's menu; deleting a call. `/api/calls` routes.
  This is the one place Polvo runs a model turn itself.
- **Handed-off work in a chat** is the same closed line as on the call screen, set in from the
  answer: the helper's face, its name and its last action (or how it ended). The caret opens its
  whole run under it, read-only; "Open" goes to its own screen, which the whole row used to do.
- **The call goes on across the app.** Move to another chat, Settings or any page and keep
  talking. Away from the call screen a **call bar** (top of the side list; on a phone, the first row
  of the window) shows the agent, the status and the time, with the two mutes and Hang up, and says
  **Needs your OK** or **New on the call screen** when something waits there. One call per browser
  tab. A call ends on a reload, closing the tab, switching space or signing out (sign-out waits at
  most 2 s for the hang-up). A call starts only from a press on Call: opening a call's address by a
  link, Back or a reload shows **No call going**. The message box's microphone is unavailable
  during a call, and a dictation already recording when a call starts is cancelled.
- **Mute the agent's voice**: a second switch beside the microphone's, on the call screen and the
  bar. The voice goes silent in that tab; the call and the captions go on. ElevenLabs still speaks,
  so it costs the same.
- **The agent knows what is on your screen**: whether the call screen is in front or you are
  elsewhere in the app (the page's name only, never its contents), the call screen's card titles
  and the one in front. The app sends it on each change, at most every 2.5 s
  (`PUT /api/calls/:id/screen`, 30 a minute per call, 8 KB); kept in the live call's memory only,
  each name redacted and fenced in the talker's prompt.
- **The agent knows more when a call starts**: the head of its own `MEMORY.md` (up to 6,000
  characters, with a line saying when it was cut) and the agents it may delegate to (up to 20, name
  and description). Read once at the start, kept in the live call's memory only, each block
  redacted and fenced as data. It is told memory may be out of date, that it cannot delegate
  itself, and to hand off what these do not cover. The prompt sent with each turn grows by up to
  about 13,000 characters, usually far less.
- **A call no longer starts from the chat's messages.** The talker used to be given the chat's
  summary and last messages, and opened calls by talking about them even when the owner asked
  something else. Now it gets neither: it starts from what is said on the call.
- **The agent reads its notes on a call.** `list_files`, `read_file` and `search_files` read the
  agent's own memory folder (`memory/`) and the space's `_shared/` (`shared/`), read only, as the
  run user: no `..`, links, dotfiles, private files or binaries; 256 KB a file, 200 lines a read
  (500 at most), 5,000 characters of text, with a note saying how to read on. Offered only to an
  agent with one of those folders; they count as lookups (3 rounds a turn, 40 a call). Served by
  the new kernel service `AgentFiles`, provided by the engine from `@polvo/workspaces`.
- **The agent can end the call.** Say goodbye or ask it to hang up: it says a short goodbye and
  calls `end_call`; the server sends an `ending` event and the page hangs up as Hang up does once
  the goodbye was spoken (at most 8 s). Not on "okay" or "thanks" alone; with work still running
  it asks first, since ending stops it. The mock has `setCallsMock("end_self")`.
- **The agent can stay quiet.** Ask for quiet and it stops: ElevenLabs' turn after 30 seconds of
  silence (`turn_timeout: 30` on the ElevenLabs agent, its most) is answered with its `skip_turn`
  tool or an empty reply, without a model call and without a `...` line in the transcript, unless
  a hand-off finished or an approval waits. Existing ElevenLabs agents are updated at their next
  call; that ElevenLabs accepts the new settings is not yet confirmed.
- **The summary.** At hang-up the fast model summarises the call (spend `voice`), told to keep who
  said what. The card shows it and appears once it is written (up to 20 s); the agent reads the
  summary, not the transcript, with your next message, and is told to confirm anything not
  attributed to your own lines. A message sent right after a hang-up waits for the write-up
  ("Writing up the call…", at most 25 s; closing the tab meanwhile asks first). A short call, a failed summary or a call ended at
  shutdown carries the end of its transcript, up to 4,000 characters. Calls cut off by a restart
  are written up once the server listens.
- **Keys.** The check passes with an OpenRouter key granted to some agents only, and says "found for
  some agents only". Calling an agent with no key it may use is refused before anything starts:
  409 `no_key`, "The OpenRouter key under Keys & logins is not granted to this agent. ..." (or "No
  OpenRouter key is set. ..." when there is none). A call's web search (and any web tool) finds a
  key granted to the agent on the call, as its runs do; it used to try only the space's and the
  server's keys.
- **Setup:** API key, **Set up** (a voice key Polvo makes and stores on ElevenLabs as a workspace
  secret; Polvo keeps only its hash), **Check**, then **Calls on**. **Regenerate key** revokes the
  old key; switching the plugin off only pauses it.
- **What it costs:** fast-model turns, lookups and call summaries are spend of kind `voice` in the
  agent's week.
  ElevenLabs' own minutes are not recorded.
- **Each agent's voice and look:** "Its voice and look" in the agent editor: an ElevenLabs voice,
  and **Drawn as** Polvo or **Portrait**, a dithered 3D bust loaded only when used. Lists and chats
  still draw the octopus.
- **New package** `@polvo/character`: the character engine moves out of `@polvo/ui` (which
  re-exports it), with a style contract and the `dither` style. Its 3D mesh is derived from
  MakeHuman's CC0 base mesh ([docs/licensing.md](docs/licensing.md#3d-assets)).
- **The voice listener**, a second listener for ElevenLabs' one route (`POST /v1/responses`), on
  **port 4440** (`POLVO_VOICE_PORT`), started only when **`POLVO_VOICE_URL`** (its public `https`
  address) is set. Two locks: the voice key and a live call. On an install it is published on
  `127.0.0.1:${POLVO_HOST_VOICE_PORT:-4440}` by the new `deploy/workspace/compose.voice.yaml`,
  which `bin/polvo` and `pnpm dev:stack` add only while `POLVO_VOICE_URL` is set (`install.sh`
  ships it, and checks port 4440 only then).
  Forward it with a Tailscale Funnel or one hostname on your reverse proxy.
  [docs/security.md](docs/security.md#voice-calls)
- **Kernel:** `Approval.rootRunId`, the root of the run that asked. Services `FastModel`, `VoiceKeys` and `VoiceControl`; `Tools.readToolsFor` and
  `invokeForCall`; `Sessions.createCall` and `endCall`; `Runs.start({ parentSessionId })`; the
  event `agent.deleted`; the card kind `call`. Session kind `call`, spend kind `voice`.
- Migration: three nullable columns on `agents` (`character_style`, `character_look`,
  `voice_id`) and the new session and spend kinds (tenant `0030_voice`, SQLite `0006_voice`), on
  both backends. They run on start.
- **Upgrade note, SQLite:** the migrator now runs pending migrations with foreign keys off and
  checks `PRAGMA foreign_key_check` before and after each file. A database that already holds a row
  breaking a foreign key is **refused before any migration runs**, with the file, the first row and
  the command to inspect it. Back up, fix or delete those rows, start again
  ([packages/db](packages/db/README.md#running-migrations)).
- New dependency: `@elevenlabs/client` 1.38.0 (MIT) in the web app. `POLVO_ELEVENLABS_API_BASE`
  points the plugin at a fake ElevenLabs, for development and tests only.
- **Not yet tested against real ElevenLabs:** the agent update for staying quiet and the silence
  replies, muting the agent's voice, the 15-second first-word limit, the rest of the call-anywhere
  work, and more: [the list](docs/voice.md#not-yet-tested-against-real-elevenlabs). Known gaps:
  approvals from a run the hand-off handed on do not reach the call screen or bar; Portrait is
  drawn only in the editor and on the call screen (#85).

### Each harness run in a Sandcrab sandbox of its own (new, opt-in, Linux)

- **`POLVO_ISOLATION=sandcrab`**: everything `users` is, and each harness run of a space (Claude
  Code, Codex, Cursor, Antigravity) starts in a [Sandcrab](deploy/sandcrab/README.md) sandbox of
  its own, made at the run's start and destroyed at its end, at a stop and at polvo's shutdown.
  The sandbox holds only the run's folders: the agent's own memory folder and the space's
  `_shared`, never another agent's memory, the memory `.git`, the database or the config. The
  harness CLIs are read-only. No network and no DNS beyond forwards into polvo's own proxies.
  Tried live on 2026-11-27 with all four harnesses.
  [docs/security.md](docs/security.md#sandcrab-sandboxes-one-per-harness-run)
- **No silent fallback.** polvo does not start when the Sandcrab server cannot be reached, refuses
  it, is incompatible or has no passed self-test. `polvo verify` prints a `Sandcrab:` line;
  Settings › About says each run starts in a sandbox of its own. A Sandcrab restart ends the runs
  in flight with one readable error; a polvo restart destroys its own sandboxes (owner label
  `POLVO_SANDCRAB_OWNER`, which must differ for each stack on one server).
- **Agents build pages in a sandbox too.** The image carries a self-contained copy of the page
  toolchain (`/opt/polvo/site-kit`), and at start the API copies it to
  `/opt/polvo-harness/polvo-site/<build id>/`, which every sandbox mounts read-only, with the
  `polvo-site` wrapper first on a run's `PATH`; older builds are removed (one that cannot be is
  left and logged). Then it runs `polvo-site --help` in a sandbox, and `polvo verify` prints a
  `polvo-site in a sandbox` line: `pass`, or `FAIL` with why, and a failure makes `polvo verify`
  exit 1. The check runs only at start: after a Sandcrab hiccup, restart polvo to run it again.
  An image built before this has no toolchain to copy, so under `sandcrab` its agents cannot
  build pages: rebuild the image. The image grows by the kit (react, vite and their
  dependencies). [docs/pages.md](docs/pages.md#where-polvo-site-comes-from)
- **What it does not give**: a Docker container on the host's kernel, not a VM; the agents of a
  space still share one user and one HOME (sign-ins, CLI state); only harness runs move, polvo's
  own git, checks, memory commands and sign-ins stay in the workspace container. Checks are next.
- **Same path for Sandcrab**: `deploy/workspace/compose.sandcrab.yaml`, turned on by the
  `COMPOSE_FILE` line in `.env`, puts polvo's data and harness CLIs in host folders at
  `/var/lib/polvo` and `/opt/polvo-harness` instead of volumes; the move and the way back are in
  [deploy/workspace](deploy/workspace/README.md#same-path-for-sandcrab). `install.sh` ships the
  file, and a server install runs on it from the start (above).
- **The Sandcrab service** as a root systemd unit, its config and the `polvo` template:
  [deploy/sandcrab](deploy/sandcrab/README.md).
- **Back to `users`** is one line in `.env` and a restart.
- **An agent's own folder** in the space's HOME, `agent-home/<space>/agents/<agent>/`, named in
  each trusted run's instructions for clones and downloads, in every mode. Tidiness, not a wall:
  the agents of a space can open each other's.
- **New package** `@polvo/launcher-sandcrab`, the only one that imports the Sandcrab SDK (a lint
  rule holds it). The SDK is a vendored tarball, `vendor/sandcrab-pilot/`, with its SHA-256 and
  source commit. [packages/launcher-sandcrab](packages/launcher-sandcrab/README.md)
- **Not tested**: a host reboot, Postgres with the same-path overlay, the server install on a real
  server. Found on the way, not caused by this: `polvo restore` of a SQLite backup fails on
  volumes and on host folders alike.

### Agent memory: MEMORY.md in context, a shared folder (new)

- **`MEMORY.md` reaches the agent.** The agent keeps one hub file in its memory folder; polvo
  gives it to the agent at the start of each conversation and again after Claude Code compacts
  one, as data in the run's context, not as instructions. Cut at 500 lines or 70 KB. The other
  files in the folder are the agent's own.
  [docs/memory-and-sandbox.md](docs/memory-and-sandbox.md)
- **One memory block, always the same shape**: the folder's path, its files (`MEMORY.md` first,
  then the most recently changed, at most 50, with size and date) and the contents of `MEMORY.md`.
  An agent's folder always has a `MEMORY.md`: an empty one is created when there is none, and is
  not recorded as a run's memory change. The shared folder gets the same block, with `INDEX.md`,
  when it holds files.
- **System instructions for every agent** live in one markdown file,
  `packages/engine/instructions/system.md`, appended to every agent's system prompt after its own
  instructions. It says the memory is the agent's own to keep. A new section there is a new
  instruction for every agent.
- **A shared folder per space**, `_shared/`, beside the agents' folders, linked in at
  `.polvo/memory/_shared/`. Every trusted run of the space reads and writes it; its `INDEX.md` is
  given with `MEMORY.md`, cut at 200 lines or 20 KB. Untrusted runs get neither.
- **"Memory: N files changed"** under a turn whose run changed the agent's memory. It opens a sheet
  with the diff and, for the space's owner, **Undo**: a new commit that puts the run's files back,
  once. The agent's page gets a read-only **Memory** section. `GET /api/runs/:id/memory`,
  `POST /api/runs/:id/memory/undo`, `GET /api/agents/:id/memory`.
- **Codex and Antigravity edit memory without asking**: a change wholly inside the agent's folder
  or `_shared/` needs no card. Moves, and paths the rule cannot read, still ask.
  [docs/security.md](docs/security.md#agent-memory)
- **The commit after a run** now holds only that run's agent folder and `_shared/`, so another
  agent's edits are recorded on its own run.
- Migration: four nullable columns on `runs` (`memory_sha`, `memory_dir`, `memory_files`,
  `memory_undo_sha`; tenant `0029_run_memory`, SQLite `0005_run_memory`), on both backends. They run
  on start; no action needed.

### Codex and Antigravity, and Claude Code over ACP (new)

- **Two new harnesses**, off until you switch them on: **Codex** (OpenAI, through the pinned
  `@agentclientprotocol/codex-acp` 2.12.0) and **Antigravity** (Google's `agy` 1.5.17). Install
  each from its plugin's page; sign in with ChatGPT (a link and a one-time code) or Google (paste
  the code back) from the same page, or save an API key. **Sign out** removes the kept sign-in.
  [packages/plugins/codex](packages/plugins/codex/README.md),
  [packages/plugins/antigravity](packages/plugins/antigravity/README.md)
- **A shared ACP base**, `@polvo/acp`: a harness plugin is a profile, and the base speaks the
  Agent Client Protocol, hardens each session, and answers every permission request in the host
  with the owner's card. [packages/acp](packages/acp/README.md),
  [docs/writing-a-plugin.md](docs/writing-a-plugin.md#a-harness-over-acp)
- **Claude Code** gets a **Transport** setting: `cli` (the default, as before) or `acp`. Both run
  one CLI, now pinned at 2.1.332; `acp` says plainly when the installed CLI is older than 2.1.323
  ("too old for ACP"). `POLVO_CLAUDE_ACP_CLI_BIN` and the second pin a review round added are
  gone. [packages/plugins/claude](packages/plugins/claude/README.md)
- **Skills on every harness.** An agent's skills reach Codex and Antigravity as a read-only
  session folder; Claude Code's skills plugin now reaches a run user too (its folders were left
  out of the run's group, and the CLI dropped the plugin without a word).
- **One "Work without asking" switch** on the agent, for every harness that can (Claude Code,
  Codex, Antigravity); the plugins' own opt-in is gone. Codex and Antigravity hold their own
  sign-in, so the switch shows a warning line under it: the agent can read and copy the space's
  own sign-ins. The plugin's **Approvals** `auto` asks the same gate.
  [docs/security.md](docs/security.md#work-without-asking-one-space-no-secrets-beside-it)
- **The agent's computer on every such harness**, not Claude Code only. Every Codex run gets a
  base config (bundled skills off, no login shell, no shell snapshot); Antigravity runs may reach
  `oauth2.googleapis.com` to refresh the Google sign-in.
- **Softened overlap rule** (until the Sandcrab sandbox): a run on the space's own Codex or
  Antigravity sign-in starts beside any run, so leads and children on those harnesses can hand
  work to each other while working without asking. A raw credential (a Claude key or login with no
  model proxy, a Cursor key, a developer's login) and a run working without asking still never
  overlap.
- **Harness CLIs by recipe id:** `POLVO_<ID>_BIN` (`POLVO_CLAUDE_ACP_BIN`, `POLVO_CODEX_BIN`,
  `POLVO_ANTIGRAVITY_BIN`, ...) and `POLVO_HARNESS_AUTO_INSTALL` take any recipe id.
  [apps/api/README.md](apps/api/README.md#configuration)

### The chat: one status line

- **"<Agent> is working. What you send now waits its turn."** is now the message box's
  placeholder while the agent works, not a line under the box.
- **The message box's other short statuses moved into its placeholder too**: "Compacting. Send
  when done.", "New chat, or /clear to reset." (what replaced `/new`), and "Writing out what you
  said. You can keep typing." One sentence at a time, no line under the box. The first two are
  short so a phone shows them whole; a screen reader still hears the whole sentence, and while
  sending is locked the Send button's tooltip gives the whole reason.
- **One line under the message box** replaces the folder picker, the worktree indicator and the
  Work and pull request strips above it: the branch, where it goes, "2 commits behind, 2 commits
  ahead of dev", uncommitted files with added and removed lines in green and red, and the open
  pull request as a link. The branch is a menu of the agent's folders; another folder starts a
  new conversation, and a dialog says so first.
- **The Changes sheet** opens from that line and holds the work rows, keeping and discarding,
  **Fetch and sync** and the pull requests. A conflict offers "Ask the agent to resolve".
  [docs/github.md](docs/github.md#the-agents-computer-real-git-and-gh)
- **The composer** grows to full width on a long message with its controls on a row below, has
  one Send or Stop button, and long error lines wrap instead of scrolling sideways.

### Chats you can delete, quieter run notices

- **Delete chat** in a chat's menu, after a confirm: the chat, its messages, runs and files go;
  its cost stays in the budget (spend kind `deleted_chat`), and the audit log gets
  `thread.delete`. Not for an agent's main chat, a child's chat, a lead's chat with open children,
  a busy chat, or a chat a plugin keeps (Slack's direct message; plugins mark one with
  `InboundMessage.keepChat`). `DELETE /api/threads/:id`, and `canDelete` on a thread.
  [apps/api/README.md](apps/api/README.md#routes-by-domain)
- **Run notices are quiet.** What a run may do (the computer, own sign-ins, where it works) sits
  behind one info mark at the turn's foot, **About this run**. A command or change allowed
  without asking shows in the run's steps, in the past tense.

### The Review page: one queue, with a rhythm

- One by one and Skip walk only what waits on you; what is already under way is listed apart,
  under **Under way**. A rhythm section on top: a streak, decisions today and this week, the
  average wait, a 16-week matrix and this visit's progress, from the decisions taken on the page in
  this browser. A short sound on decide and skip, a chime when the queue is empty, with a **Sound**
  switch. The place called Overview is now **Home**.
  [docs/orchestration.md](docs/orchestration.md#the-merge-limits-and-the-review-queue)

### GitHub: no size limit by default

- A review has no size limit unless you set one: **Skip large pull requests** and **Max changed
  lines** in the automation's review step. A pull request skipped for its size or the per-PR
  review cap stops the loop and waits on you, and a size skip posts one comment per commit.
  [docs/github.md](docs/github.md)

### GitHub: the review loop waits when it cannot read CI

- **Behaviour change: Actions: Read is needed by the review loop.** When Polvo cannot read a
  commit's workflow runs (GitHub answers 403, 401 or 404), CI there is "unknown", whatever the
  check runs and commit statuses say. Before, a token without Actions: Read could let a pull
  request be called ready, or a fix land, with CI unseen. Now Polvo calls nothing ready, starts no
  CI fix and re-runs nothing on that commit, and reads again every 15 minutes. Check runs or
  statuses unreadable alone hold nothing, as before.
- **Fixes wait too** where GitHub CI checks them: Bram's fix and the base sync are skipped
  (`ci_not_run`) with one comment, "Fixes are paused until CI on this commit can be read.", and
  start by themselves once CI can be read. Where Polvo's sandbox checks the fixes they still run.
- **What you see.** The Review page entry is "Waiting on you:" with the pull request's title and
  counts in your badge. It names Actions: Read only when GitHub's refusal named it; otherwise it
  says to check the token's access to the repository and its Actions permission. Settings ›
  GitHub says, under "Connected", "The review loop is waiting: polvo can't see whether CI ran
  until the token has Actions: Read."
- **What to do.** On GitHub, give the bot's token Actions: Read (write too, for the one re-run),
  then press Check again. The token still counts as working without it: chats and Work do not
  need it. The loop goes on at its next read, up to 15 minutes later.
- **Limits.** A commit called ready before this change is not judged again. A CI read that fails
  outright (rate limit, GitHub down) pauses nothing, as before.
  [docs/github.md](docs/github.md#the-review-loop-review-and-fix-issues)

### Health pass: one config parser, typed errors, logs you can search, a factory team

- **The default team is a software factory.** First run offers Noor, Bram, Wren and Scout as
  starters, with first messages about your project. Juno is a planner only: it returns an ordered
  plan and runs none of it, with lines to Noor and Scout only. The morning summary, Plan my day and
  the weekly memory tidy run as the main agent. When a plugin installs core agents (Bram and Wren
  with GitHub), the main agent gets a line to each at once. The team step of first run says what
  Bram and Wren do once GitHub is connected.
  [packages/bundles/README.md](packages/bundles/README.md),
  [docs/onboarding.md](docs/onboarding.md)
- **New boot refusals (exit 2).** These values used to crash the start later (exit 3) or were
  accepted; the API now lists them with every other configuration problem and does not start:
  `POLVO_AGENT_POOL` starting at uid 0, a bad `POLVO_UNTRUSTED_POOL`, a `POLVO_MIN_FREE_GB` that
  is not a number, `POLVO_MCP_PORT`, `POLVO_PAGES_PORT` or `POLVO_EGRESS_PORT` outside 0–65535,
  and a `POLVO_GITHUB_API_BASE` or `POLVO_GITHUB_GIT_BASE` that is not an `http(s)://` URL. Pools
  may now have spaces around the dash. `POLVO_EGRESS_ALLOW` splits on spaces as well as commas,
  and an entry that is not a host name is logged as a warning instead of dropped silently. Every
  variable, with its type and default:
  [apps/api/README.md](apps/api/README.md#configuration)
- **The `polvo` command reads `.env` every time**, taking only what the shell left unset.
  `POLVO_DB` and `DATABASE_URL` count as one setting: when the shell sets either, neither comes
  from the file.
- **Log lines changed.** The boot line is `database opened`, with the database in a `database`
  field (it was `database: sqlite …`). Kernel lines name `pluginId` and `spaceId` (were `plugin`
  and `space`). A caught error is logged whole as `err`, with its code, stack and cause, all
  redacted. Every GitHub read the plugin degrades logs `github read failed: treated as
  unreadable`. Postgres migration notices, idle pool errors and pages 500s are logged.
- **GitHub.** A fix and a base sync never run on the same head at once. A sandboxed check killed
  with exit 137 (out of memory) is the sandbox's failure, never a failed check or a spent try. A
  batch cut short while its sandbox slot was being prepared is queued again, up to 2 times.
  Reading one CI job's log stops after 60 seconds. [docs/github.md](docs/github.md)
- **Research tool errors** now start with `ResearchError:` (was `Error:`), as the plugin throws
  its own typed error.
- **Removed:** the homelab systemd install (`deploy.sh`, its units, Caddy snippet and templates;
  every machine runs the workspace container, [deploy/homelab](deploy/homelab/README.md));
  `backup.sh` and `restore.sh` host modes (only `--volume`, which `polvo backup`, `polvo restore`
  and `polvo upgrade` run); the legacy plain-text pid lockfile of SQLite (no released build wrote
  one; such a file is now refused like any other file that is not a polvo lock). Unused exports:
  `pullRequestResult` from `@polvo/shared` and `WEB_TOOL_NAMES` from `@polvo/web-tools`.

**For contributors.** `loadConfig` in `apps/api/src/config.ts` is the only parser of the server's
environment; the engine's env parsers (`engineConfigFromEnv`, `egressAllowFromEnv`,
`checkTimeoutFromEnv` and the rest) and workspaces' `loopbackGitBaseFromEnv` are gone. A new
leaf package, `@polvo/base`, holds `CodedError` (every package's error class extends it and keeps
`cause`) and the shared helpers. The catch policy, log shape, helper copies and `process.env` are
checked by four `polvo/*` ESLint rules, all errors. The largest files (runner, proposals,
threads, workspaces, automations, compose, market, sandbox slot, isolation self-test) are split
into modules over one context object. [docs/coding-standards.md](docs/coding-standards.md#errors)

**For contributors: faster checks.** `pnpm checks --scope step` checks a flow step: build, lint
and typecheck as before, the changed packages' tests on SQLite only, and in the engine, API and
web app only the test files related to the change; its summary says it is not a full pass.
`--scope full` (the default) is the old check. A check host runs several checks at once (slots),
and a run sizes its jobs, workers and shards from the host's CPUs and memory.
`node scripts/checks-remote.mjs` sends a commit from a laptop to a check host and starts its check
there. [docs/dev.md](docs/dev.md#checks-on-a-check-host)

### SQLite is the default database; Postgres is opt-in

- **SQLite by default.** A new install keeps its database in the data volume, under
  `/var/lib/polvo/db`: `polvo.db` and one file per space, mode 0600, WAL. No database container.
  The boot log says which database it opened (`database opened`, with
  `"database":"sqlite /var/lib/polvo/db"`).
  [deploy/workspace/README.md](deploy/workspace/README.md#database)
- **`POLVO_DB`** chooses: `sqlite:/absolute/dir` or `postgres://…`. `DATABASE_URL` alone still
  means Postgres. Setting both is an error.
- **Postgres, opt-in.** `install.sh --postgres` for a new install, or `compose.postgres.yaml` on
  top of `compose.yaml` by hand.
- **One process per SQLite database.** A `polvo` command that needs the database (`migrate`,
  `reset-password`, `export-settings`, `import-settings`, `db-restore`) while the server runs
  stops and says so. Stop the server first.
- **Settings export and import.** `polvo export-settings <file>` and `polvo import-settings <file>`
  move accounts, spaces, agents, skills, saved logins, workspaces, automations, plugins and
  permission rules between installs, on either database. Chats, runs, published pages and history
  stay behind. The import needs the same `CREDENTIALS_MASTER_KEY`.
- **Backup and restore on SQLite.** `polvo backup` copies the SQLite files online while the server
  runs (`polvo db-backup`), checks each copy, and `polvo restore` puts them back. Each file is
  consistent on its own, not with the others.

**Upgrading.** Nothing to do. An install with `postgres.env` and `DATABASE_URL` stays on Postgres,
and the migrations change nothing. It never switches to an empty SQLite database by itself. To
move to SQLite, follow "From Postgres to SQLite" in
[deploy/workspace/README.md](deploy/workspace/README.md#from-postgres-to-sqlite).

**For contributors.** No SQL, driver or database handle outside `packages/db`: ESLint,
`scripts/db-boundary.mjs --strict` and a boundary test enforce it. `POLVO_TEST_DB=sqlite` runs the
database suites without a server. CI runs the database suites on both backends and tests only the
packages a change touched. `pnpm checks` runs everything CI runs on one machine.
[CONTRIBUTING.md](CONTRIBUTING.md#tests)

### Sandboxed checks get a network of their own

- **A private loopback per step.** Each sandboxed check step runs in a fresh user and network
  namespace: tests that bind or reach `127.0.0.1` now pass, and nothing outside the step (API,
  proxies, Postgres, LAN, other slots) is reachable. Registry steps reach the egress proxy only,
  through a relay to its unix socket. Setup failure fails the step; it never falls back to the
  container's network. [docs/security.md](docs/security.md#sandboxed-checks-a-network-of-their-own)
- **Deploy:** `deploy/workspace/seccomp.json` allows `unshare`/`clone` with `CLONE_NEWUSER` and
  `CLONE_NEWNET` only, and `compose.yaml` pins `apparmor=docker-default`. Copy both into an
  existing stack folder before `up`. The image adds iproute2. The systemd install refuses
  namespaces (`RestrictNamespaces=yes`), so checks fail closed there; homelab hosts need `python3`.

### GitHub: the review loop runs to "Ready to merge"

- **Review → fix → land → CI → ready.** Under "Review and fix issues", a pull request goes round
  until it is ready or needs you: base sync, review by **Wren**, fix by **Bram** (core agents,
  installed when missing), landed per **Fixes go onto** (`landFixes`: `own_prs`, `same_repo`),
  GitHub CI watched on the new head, a red CI re-run once then fixed from its logs, and one
  "Ready to merge" comment only with CI green on that exact commit.
  [docs/github.md](docs/github.md#the-review-loop-review-and-fix-issues)
- **Checks before landing** (`checksMode`): `ci` (default; GitHub CI decides, sandbox only where
  CI never ran) or `sandbox`. A check red only in the sandbox with CI green no longer blocks.
- **Base sync.** Behind → GitHub's update branch; conflict → Bram's merge commit, landed under
  the land rules. Conflicts in lockfiles, manifests, CI or agent settings come to you.
- **Caps:** fix rounds (`fixPrsPerPr`, a CI fix is one), tries (`attempts`), syncs (`syncsPerPr`,
  default 3), one CI re-run and one CI fix per commit.
- **Stops are never silent.** A fix or sync that stops short posts one "polvo stopped" comment
  with the reason and adds `needs-human`.
- **Answer in Polvo.** Questions get an answer form on the Review page; the reply on GitHub is
  redacted. The Review page also shows each pull request in the loop (waiting on, round, try,
  CI, last stop).
- **Token:** Actions **read and write** (read CI logs, re-run once) and Commit statuses read.
  Without Actions read the loop cannot see CI and says so.

### The agent's computer, slice 1 (new, off by default)

- **Computer runs.** With `POLVO_COMPUTER=on` in `polvo.env`, an agent that works without asking
  (Claude Code), started by the space's owner, gets a shell with open internet (443, public hosts),
  real `git` and `gh`, and tool homes under its HOME. Children, helpers and report wake-ups inherit
  it; a schedule routine the owner wrote and switched on gets it; a Slack message only from a
  member id on the plugin's new **Who gets the agent's computer** list. Never untrusted runs, GitHub
  reviews and fixes, members' messages or development mode.
  [docs/security.md](docs/security.md#the-agents-computer)
- **The GitHub token, lent per command.** A broker on the tool proxy lends the bot's token to git's
  credential helper and the `gh` shim for one command; it is never in the run's env, HOME or
  checkout. First lend per repository is audited (`computer.credential`). The token page link now
  asks for Commit statuses and Actions read too; the GitHub screen says Polvo does not protect your
  default branch. [docs/github.md](docs/github.md#the-agents-computer-real-git-and-gh)
- **Guidance in the image.** `/opt/polvo/agent`: gh pinned by sha256, a pre-push hook (no push to
  `main`, `master`, the base or default branch; no tags, workflow changes or secret-looking files)
  and a `gh` shim (no `pr merge`, repository, secret or workflow changes). Guidance, not a wall.
- **Four new self-test lines** gate it: the API's env, the database, the API's ports and the data
  folder are out of a run user's reach. `polvo verify` and Settings › Security show them as
  "Agent's computer".
- **Adopt, not fold.** A computer run's commits go into the chat's branch at run end and before a
  merge or check reads it. [docs/orchestration.md](docs/orchestration.md#computer-runs-the-agents-own-commits)
- **Work rows** in the chat (branch, pushed and unpushed commits, pull request, checks,
  View changes; since moved into the Changes sheet, see "One status line" above), a **Network** section in each run's details, and the space's hosts in Settings ›
  Security. A computer run is not offered the proposal tools or the GitHub chat tools.
- **New routes:** `GET /api/threads/:id/work`, `GET /api/sessions/:id/work/diff`,
  `GET /api/runs/:id/egress`, `GET /api/space/egress`. New tables `run_egress` and `session_work`;
  new columns on `automations` and `automation_runs` (tenant migrations 0017 to 0020).
- **Every run with a run user** now starts with an OOM score of 800. Backups leave out the tool
  homes.
- **Turn it off:** `POLVO_COMPUTER=off` and `docker compose up -d`. Runs are standard runs again.
- **Known limits:** a Slack message queued across a restart, and a computer run's descendants after
  a restart, are standard runs. Autofix in the box is not built: GitHub fixes are untrusted edit
  runs, as before. [docs/security.md](docs/security.md#known-limits)

### Pull request proposals, stacked pull requests, one review queue (new)

- **A chat's pull request is now a proposal the owner approves.** It shows on the lead chat, in a
  "Pull requests" stack above the message box, with a View changes diff. Nothing is pushed until
  the owner approves, and an approval holds for the commit and text the card showed. Keep changes
  makes no proposal. [docs/orchestration.md](docs/orchestration.md#pull-request-proposals)
- **Stacked pull requests.** A stacked child is proposed on top of its lead's proposal; "Approve
  stack" approves bottom-up. A watcher (60 s) retargets the upper pull request when the lower one
  merges, audited, and marks "needs sync" after a squash or rebase. It never force-pushes.
  [docs/github.md](docs/github.md#the-watcher)
- **Agent git tools:** `git_status`, `propose_pull_request`, `update_pull_request`,
  `withdraw_pull_request`, `list_pull_requests`. The agent holds no credentials and names no branch.
  [docs/github.md](docs/github.md#what-an-agent-can-do-with-git),
  [docs/security.md](docs/security.md#pull-request-proposals)
- **One review queue.** `/review` lists approvals, merges, ready children and proposals; the
  strip badge and the sidebar pill read the same count. `GET /api/review` gains `entries` and
  `count`. A one-by-one mode is at `/review?focus=<entry id>`.
- **New routes:** `GET|POST /api/threads/:id/proposals`, `GET /api/proposals`,
  `GET|PATCH /api/proposals/:id`, `GET /api/proposals/:id/diff`,
  `POST /api/proposals/:id/decision|approve-stack|withdraw`. New table `pr_proposals`
  (migrations 0013, 0014).
- **Fixed:** a merged stacked child no longer offers "Open a pull request" (it said "no workspace
  folder"); it says its work goes out with the lead's pull request.
- **Known limits:** "Own pull request" for a stacked child is not built. A change of base sends an
  approved child back for approval, even when its range shrank. Not yet tried against real GitHub
  end to end.

### Fetch and sync works with kept changes

- **Kept changes no longer block "Fetch and sync".** A chat's folder with committed changes that
  are not sent yet used to answer "Open a pull request or discard them, then sync", while a push
  from its old base could fail. The sync now merges the base branch's tip into the chat's branch
  (a merge commit by the owner), updates the files, and records the new base, so the chat's
  changes, the push and the CI configuration check compare against it and show only the chat's
  own work. A pull request already open stays the same one; the next push is a plain
  fast-forward. [packages/workspaces/README.md](packages/workspaces/README.md#checkouts-62-and-threads)
- **A merge that would conflict changes nothing.** The toast names the files (the first three)
  and says to ask the agent to bring the folder up to date, or to discard the changes.
- Unsaved changes, a rewritten base and kept changes that already landed keep their behaviour.
- **A push GitHub refuses for the `workflow` scope says what to do:** sync the folder with its
  base first (Fetch and sync), then try again. [docs/github.md](docs/github.md)

### A strip of places on the far left (new)

- **The places moved from a dock under the chat list to an icon strip on the far left** on tablet
  and desktop: Overview (`/office`) first, then Chats, Review, Automations, Pages, with Settings
  at the foot. The name shows beside the icon on hover or focus. It is one tab stop; the arrow keys
  move along it and Home and End jump to its ends. Chats shows a lime dot when something elsewhere
  waits for you, Review its open count. [docs/design/ux.md](docs/design/ux.md#3-layouts)
- **The phone keeps its bottom dock** of five (no Overview). Overview is reached from the
  "Overview" link in the line above the chat list, which is plain text on wider screens.
- On a tablet, a focus screen hides the strip and the list, as it hid the dock.

### Node 26 required; pnpm without corepack

- **Node 26 or newer** (`package.json` engines `>=26`, `.nvmrc` 26, `@types/node` 26, the image
  on `node:26-bookworm-slim`). `deploy.sh install` and `deploy.sh release` stop on an older Node.
- **pnpm is installed once, at the pinned version.** Node 26 ships no corepack. The image runs
  `npm install -g` with the version `package.json`'s `packageManager` names; a plain host's
  operator runs `sudo npm install -g pnpm@10.30.3`. `deploy.sh release` stops when there is no
  pnpm or it is not the version the release pins, and prints the command. CI already reads the pin
  through pnpm/action-setup. [deploy/homelab/README.md](deploy/homelab/README.md#upgrading-to-the-node-26-release)
- **Sandboxed checks download no pnpm by default.** The engine's `untrusted/bin/pnpm` no longer
  runs corepack: it is found only when no pnpm is installed, says so and exits 127. Steps run with
  `npm_config_manage_package_manager_versions=false`, so a repo that pins another pnpm runs the
  installed one, unless its `pnpm-workspace.yaml` sets `managePackageManagerVersions: true`; that
  is a default, not a wall. `deploy.sh verify` runs `pnpm --version` as a slot user.
- Tests: jsdom suites (`apps/web`, `apps/www`, `packages/ui`) run with
  `--no-experimental-webstorage`, because Node 25 and later define their own `localStorage`,
  which hid jsdom's.

### Cursor continuity, subscription billing and Polvo's tools on Cursor (new)

- **A fresh conversation carries what came before.** When a harness starts a new conversation in a
  chat with earlier runs (Cursor by default), the run's instructions hold a record of the earlier
  turns: what was asked and what each run answered, redacted, newest kept within 32,000 characters,
  marked as data and not as orders. Untrusted runs get none. The prompt is larger, so a fresh
  Cursor run's estimate goes up. [docs/orchestration.md](docs/orchestration.md#what-a-fresh-conversation-is-given)
- **Switching harness or model** after a run opens a new segment with a hand-over note. On Claude
  Code the old agent is asked on a fork first, which is a short paid run and can take up to 60
  seconds; otherwise the record is used. A switch while a run is going is refused as busy.
- **A resumed run that fails before any output starts over once, fresh** (Claude Code too), with a
  notice. Not when the harness refused the run before starting it. A resumed Cursor chat counts as
  nearly full after 12 runs and the next run starts a new segment from a summary.
- **Continue chats** (Cursor, experimental, off by default): each message resumes the agent's Cursor
  chat. Chats are kept in `harness-state/<space>/`, outside the space HOME (new folder under the
  data folder, in `backup.sh`, deleted with the space). It switches on only after **Check continue**
  passes on the installed CLI, and off again when a check fails or the CLI updates.
- **Polvo's tools on Cursor** (experimental, off by default): a Cursor agent can lead, spawn and
  merge children, and use app tools, over MCP. Each run gets its own HOME with one `polvo` server
  and exact `Mcp(polvo:<tool>)` allow rules; `--approve-mcps` and `--force` are never passed. It
  switches on only after **Check tools** passes. [docs/security.md](docs/security.md#cursor-chats-and-polvos-tools)
- **Subscription billing** per harness (Claude Code and Cursor): Billing in the plugin's settings,
  pay per use by default. A subscription run counts $0 against the budgets, shows "Subscription ·
  about $X API-equivalent", and stops on its own turn and minute limits (defaults 80 and 30, under
  the server's limits) instead of the dollar meter. Paid tools still count. A used-up week does not
  refuse it. Claude Code on an API key is always pay per use. Settings › Budget says so.
  [packages/engine/README.md](packages/engine/README.md#budget-srcbudget)
- Cursor's **Estimate factor** setting is applied now. It was read nowhere before.
- Plugin page: it reads again every 5 seconds while open, and every button re-checks the status
  afterwards. A toggle is shown on only while it is in effect, with the reason when it is off.
- Plugin contract: `SpaceContext.data`, `Plugin.settingLocks`, `SpaceContext.locksChanged()`,
  `RunRequest.stateDir`, `retry: false` on a harness error, and a `default` on a select field.
  [docs/writing-a-plugin.md](docs/writing-a-plugin.md)
- **Security.** A Cursor run, test prompt or check is refused when its HOME holds
  `.cursor/mcp.json` or `.cursor/hooks.json` (the CLI starts the programs in them with the run's
  key), and so is a kept chat folder that holds one. **In development, a global
  `~/.cursor/mcp.json` now stops every Cursor run until you move it aside.** Accepted residuals:
  the check runs once at spawn, and the run's own shell can read its MCP token.
  [docs/security.md](docs/security.md#cursor-chats-and-polvos-tools). Reviews:
  [a](docs/reviews/cursor-continuity-a.md), [b](docs/reviews/cursor-continuity-b.md),
  [c](docs/reviews/cursor-continuity-c.md), [final](docs/reviews/cursor-continuity-final.md).
- Migrations `0011_plugin_data` and `0012_subscription_billing` (additive, run on start).
- Homelab: after this release Continue chats and Polvo's tools show off until Check continue and
  Check tools are pressed, even if Continue chats was on before:
  [deploy/homelab/README.md](deploy/homelab/README.md), "Upgrading to the Cursor continuity release".

### CI on GitHub (new)

- **CI** (`.github/workflows/ci.yml`): one job, `check`, runs install, build, lint, typecheck and
  test against Postgres 17 with pgvector. Pull requests into `dev` and `main` run the affected
  packages (the full suite when files outside `apps/` and `packages/` change); pushes to `dev` and
  `main` run everything; docs-only changes skip it. A first step lists changed build, test and CI
  files on a PR. No secrets, read-only token. Dependabot updates the pinned actions monthly.
  Deploys stay manual. [CONTRIBUTING.md](CONTRIBUTING.md#continuous-integration),
  [docs/security.md](docs/security.md#ci-threat-model)
- `POLVO_REQUIRE_TEST_DB` (`1`, `true` or `yes`): database test suites fail instead of skipping
  when Postgres does not answer. CI sets it.
- `LINT_HEAP_MB` sets `pnpm lint`'s heap (default 8192).
- Turbo hashes `tsconfig.base.json`, `vitest.shared.ts` and the design prototype read by a `@polvo/ui` test.

### Leads and children (new)

- A lead agent splits a job into **children**: chats of their own that work in parallel, in the
  background, each in its own copy of the folder, and report back. The lead is woken with their
  reports (several at once come as one message), checks the work and merges it.
  [docs/orchestration.md](docs/orchestration.md)
- Seven lead tools: `spawn`, `children`, `message_child`, `stop_child`, `sync_child`,
  `merge_child`, `run_checks`. Stacked children are cut from the lead's branch and merged back
  here; independent ones end as a pull request.
- **Can lead** switch per agent; setup turns it on for the main agent. Bundles never set it. On
  an existing database it starts off for every agent.
- **Merge limits and the review queue** (`/review`): a merge over 1000 lines or 25 files, or one
  touching CI, package scripts, migrations, sensitive files, symbolic links or agent config, waits
  for the owner: approve, reject or send back. Only the space's owner decides. The limits and the
  number of children per lead are in Settings › Leads and merging.
- **Check command** per folder, run by `run_checks` in the lead's or a child's copy (a child's
  without network).
- **Many chats per agent:** a default chat plus New chat, All chats, rename and archive. `/new` is
  gone; `/clear` stays. In Slack a top-level direct message goes to the default chat and is
  answered top-level; every Slack thread is its own chat.
- **Run slots:** `POLVO_MAX_RUNS` slots, a first and a background queue (children never take the
  last slot), "Queued, N ahead" in the chat and a slot meter. Each run gets `POLVO_RUN_SLOT` and
  `POLVO_PORT_BASE` (100 ports of its own from 20000).
- **A test database per slot** with `POLVO_TEST_PG_URL` (a separate Postgres): each run gets
  `POLVO_TEST_DATABASE_URL`, fresh for that run. This repository's tests fall back to it.
- After a restart, working children are marked failed with a report, and undelivered reports and
  approved merges are handled.
- Requires git 2.38 or newer: the API does not start with an older one.
- Homelab: a `test-db` service, firewall rules for the test Postgres, the run slots' ports, the
  ephemeral range and loopback replies (loopback addresses only), new checks and a WARN list in
  `deploy.sh verify`, a root-only stack `.env`. Rerun `install` before `release`:
  [deploy/homelab/README.md](deploy/homelab/README.md), "Upgrading to the leads-and-children
  release".
- Accepted risks from the review, and the planned OS user and network namespace per run:
  [docs/security.md](docs/security.md#orchestration-accepted-risks). Review:
  [docs/reviews/orchestration-review.md](docs/reviews/orchestration-review.md).

### The office, children with no folder, and written commits (new)

- **`/office`** shows the team live, read-only: who runs now, "×N" for several runs at once, "for A,
  B" for who each works for, the lines in use glowing. The sidebar line now reads "OVERVIEW · 3 OUT
  OF 6 RUNNING · 2 WAITING", and Overview links to it. It polls `GET /api/office` every 2 seconds.
  Routine and channel runs are counted but work for nobody on the page. `/team` reads the same
  data, so a run in a child chat lights its lead's line. [docs/orchestration.md](docs/orchestration.md#the-office)
- **Children with no folder.** `spawn` with `folder: "none"`, or from a lead in Scratch, makes a
  scratch child: no copy, no branch, no merge; its report is the result. It ends `done`, which
  frees its place, and `message_child` reopens it (within the limit). `merge_child`, `sync_child`
  and `run_checks` refuse with `no_folder`. Closing it removes its scratch folder. New `children`
  states and kind need migration 0010 (runs on start).
- **Commit and pull request text is written for reviewers.** Keep changes and Open a pull request
  ask the chat's agent for the message on a fork of its conversation (Claude `--fork-session`;
  other harnesses get a plain text from the changed files), capped at 90 seconds. The host
  validates it and defuses mentions, closing keywords, credit trailers, HTML and images. The branch
  is `polvo/<slug>`, pushed create-only, with `-2` to `-4` or the short sha when the name is taken.
  The body has What and why, Checks done, Technical context and a footer; the approval card shows
  all of it. `/commit <note>` still wins. [docs/orchestration.md](docs/orchestration.md#commit-and-pull-request-text)
- A GitHub review diffs a pull request against its own base branch, not the folder's default.
- Fixed: a folder check stopped while its copy was being read no longer starts.
- Accepted risks from the review: [docs/security.md](docs/security.md#orchestration-accepted-risks).
  Review: [docs/reviews/office-review.md](docs/reviews/office-review.md).

### GitHub plugin (new)

- Polvo reviews pull requests as a bot account you own: one comment review per new commit, from
  a read-only, locked-down run. It never approves, requests changes or merges.
  [docs/github.md](docs/github.md)
- **Auto review** and **Auto fix** per repository, with a program picker (Claude Code; Cursor is
  refused for now), daily limits, and pause per repository or for everything.
- Auto fix opens a small stacked pull request into the PR's own branch, after the repository's
  checks pass in a sandbox. In development mode it opens a draft that says checks did not run.
  Forks get a review only.
- Findings that need a person arrive as an approval, a `needs-human` comment and label, and a
  notification. Approve means "fix it".
- The switches are two ready-made automations you can open, edit, duplicate or reset. Agents get
  four GitHub tools; anything they post asks you first.

### Notifications (Web Push)

- Settings › Notifications: turn on notifications per device (iPhone: add to the Home Screen
  first), choose what notifies, see your devices, send a test. [docs/notifications.md](docs/notifications.md)
- Admins set `POLVO_VAPID_*` once (`polvo vapid-keys`) and keep them. No third-party library.

### Plugin system hardening

- **Breaking for plugin authors:** `manifest.apiVersion` (today `1`) is required, and the
  manifest is validated with a schema. `manifest.uses` declares services, secrets, hosts and
  events; undeclared service use is audited (`POLVO_PLUGIN_STRICT=1` refuses it).
- Every call into a plugin has a deadline and an error boundary. A hung or failing plugin shows
  as `error` or `degraded` (the failure ledger) instead of taking down the API or a space.
- Scoped services: bound to one space, no `provide`, no `approvals.decide`. A space that fails to
  open at boot no longer stops the others.
- `ctx.jobs`: kernel-owned pollers and one-off jobs, single-flight and aware of sleep.
- One plugin registry (`apps/api/src/plugins/registry.ts`); the plugins page reads `plugin.facts`
  and `manifest.icon`. `BundledAgents` service.
- Bundled automations installed per instance with `$param` slots; triggers may fire with
  `overlap: "allow"`.
- Untrusted runs: managed workspaces, pinned checkouts, the untrusted run profile, `commitFix`,
  `publishFix` and `Sandbox.exec`.
- The conformance suite checks `apiVersion`, `uses`, deadlines, idempotent reconfigure and leaks,
  for every plugin. Guide: [docs/writing-a-plugin.md](docs/writing-a-plugin.md).

### Security fixes

From the audit in [docs/reviews/security-review.md](docs/reviews/security-review.md); the design
is in [docs/security.md](docs/security.md).

- **S-01:** the model credential no longer sits in agents' environments: a local model proxy adds
  it host-side. `POLVO_MODEL_PROXY=off` restores the old behaviour.
- **S-02:** Cursor runs refuse repositories with Cursor or Claude permission files; more shells
  and interpreters are denied.
- **S-03 (partial):** private run folders and files; a fresh HOME for untrusted runs.
- **S-04:** a `Host` header check against DNS rebinding (`POLVO_ALLOWED_HOSTS`).
- **S-05, S-06:** `research_read` follows the run's network setting and connects to the address
  it vetted; untrusted runs get no app tools.
- **S-07:** the sign-in rate limit uses the real client address behind a local proxy, plus a
  per-account limit.
- **S-08:** commands too long to show in full on an approval card are refused.
- **S-09:** better-auth 1.7.14, drizzle-orm 0.45.4, @fastify/static 10.1.8.
- From the round's review: sandboxed checks run in a slot-owned copy, never chowning the checkout
  (R-01); untrusted HOMEs reachable in users mode (R-02); the loop guard needs the bot's id and an
  install mark (R-05, R-10); `Sandbox.exec` checks the calling plugin (R-11).

### Refactors

- The tool pipeline split into named steps (H-16); the automation runner's node step extracted
  (H-19); one graph rule table shared by the validator and the web mock (H-17); one sensitive-path
  list (H-21).
- A lint ratchet for complexity, size and empty catches (warnings first). Compose logic moved
  out of `compose.ts` (H-20). Test hygiene and parallelism that fits an 8-core machine.
- Report: [docs/reviews/codebase-health.md](docs/reviews/codebase-health.md).

### Deploy

- The homelab setup can run behind Caddy or another reverse proxy, and `deploy.sh release` runs
  unattended through an askpass helper, with corepack pnpm. Slot users for sandboxed checks,
  a configurable Postgres port, and an `env.example` that covers every variable.
  [deploy/homelab/README.md](deploy/homelab/README.md)

### Docs

Getting the repository ready to publish as open source. No behaviour changed.

- A new README for people who are not engineers as well as developers, with the Polvo mascot
  (`docs/assets/polvo.svg`), a quick start, bring-your-own-keys, and an honest status section.
- The licence is stated everywhere: `AGPL-3.0-only` in every `package.json`, the licence text in
  `LICENSE`, and [docs/licensing.md](docs/licensing.md) in plain words, with the third-party
  licences. A draft contributor licence agreement is in `CLA.md`; it needs legal review.
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, and GitHub templates for bug reports,
  feature requests and pull requests.
- Developer docs: [architecture](docs/architecture.md), [coding standards](docs/coding-standards.md),
  [patterns](docs/patterns.md), and an index of every doc in [docs/README.md](docs/README.md).
- `AGENTS.md` and `CLAUDE.md` are now a generic brief for coding agents. Personal references were
  removed from docs and code comments.
- New guides: [GitHub](docs/github.md), [notifications](docs/notifications.md),
  [writing a plugin](docs/writing-a-plugin.md) and [security notes](docs/security.md); the
  architecture, patterns and kernel docs follow the plugin hardening.

## First version (2026-11-10)

The first working version of Polvo, run and accepted on a developer's Mac. Nothing is hosted or
deployed. It came out of three pieces of work.

### The product

- A chat app where you talk to a main agent, Polvo, which answers simple things and hands the rest
  to a team of agents. Each agent has one ongoing chat, its own memory and its own spending limit.
- Agents run on your own Claude Code or Cursor login. Polvo never runs the agent loop itself.
- Anything that publishes, sends, pushes or needs a permission waits for your approval in the app.
- Work in your own git repositories happens in separate checkouts, which you can review, commit,
  discard or turn into a pull request.
- Agents build small websites: a private preview first, publishing only with your OK.
- Skills, a team screen for who may hand work to whom, automations (scheduled or manual routines),
  a budget, keys and logins kept out of agents' reach, and a Market of ready-made agents, skills and
  automations. Slack and a research pipeline are optional plugins.
- One command starts, stops, checks and resets the whole stack for development (`pnpm dev:stack`).
- A setup for a Linux home server is written but has never been run.

### Fixes from the first live test

- Every message renders markdown as rich text, tables and math included; previews stay plain text.
- Every agent has `search_web` (Tavily) and `ask_web` (Perplexity Sonar Pro through OpenRouter).
- Agents can read and write their memory folder from inside the sandbox.
- First run sets up your main agent first (name, look, personality), then lets you pick its team.

### A new look: direction A

- The app and the landing page share one design kit: paper, ink, sky, lime and flame, light by
  default, flat, with no cards inside cards. Phosphor icons replace lucide.
- Every agent is drawn by the Polvo character engine and shows what it is doing (working, needs you,
  done, failed, sleeping) on the roster, in the thread header and in the inbox. Approval and delete
  surfaces stay plain.
- The main agent is called Polvo by default. Installs that chose another name keep it.
- Settings has a danger zone: delete a space or the whole account, confirmed with
  `sudo delete <space name>` and your password.
- Market updates keep the names and looks you gave your agents.
- A page an agent builds always reaches you as a preview card; agents never see or retype the
  preview link, and a helper agent keeps its page tools when the main agent delegates to it.
