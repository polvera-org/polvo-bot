---
section: Fixes
issues: [389]
---
**Codex says when a run cannot read the space's ChatGPT sign-in.** With the ChatGPT sign-in
from the Codex plugin page, a run could fail with "Codex is not signed in" while the plugin page
said signed in: the page looks at the stored sign-in from the server, and Codex answers a
sign-in file it cannot open inside the run exactly like no sign-in at all. Each Codex run now
checks the stored sign-in as the run's own user, where the run is (in a Sandcrab sandbox too).
When it cannot read it, the card says "Codex found no ChatGPT sign-in it could read for this
space in the run", tells you to sign in or paste an API key if nobody has, and, if the page
already says signed in, that the file's owner or mode does not match the run's user. It adds what
the run saw: its user and group, and the owner and mode of the file and the two folders above it. The server log has the whole line ("the run could not read its
sign-in"). No file content is shown.
