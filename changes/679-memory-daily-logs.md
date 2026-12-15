---
section: Agents
issues: [679]
---
**Agents keep what they did in a daily log, and `MEMORY.md` for how to work.** Agents used to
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
call's talker is told where the daily log is.
