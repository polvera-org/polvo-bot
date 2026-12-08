---
section: Work loop
---
**The awaiting-owner count no longer counts stale pull requests.** `work_status` counted a pull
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
