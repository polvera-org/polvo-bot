---
section: Fixes
issues: [389]
---
**Codex says when a run cannot read the space's ChatGPT sign-in.** With the ChatGPT sign-in
from the Codex plugin page, a run could fail with "Codex is not signed in" while the plugin page
said signed in: the page looks at the stored sign-in from the server, and Codex answers a
sign-in file it cannot open inside the run exactly like no sign-in at all. Each Codex run now
checks the stored sign-in as the run's own user, where the run is (in a Sandcrab sandbox too).
When it cannot read it, the card says "Codex could not read this space's ChatGPT sign-in in the
run", what to do, and what the run saw: its user and group, and the owner and mode of the file
and the two folders above it. The server log has the whole line ("the run could not read its
sign-in"). No file content is shown.
