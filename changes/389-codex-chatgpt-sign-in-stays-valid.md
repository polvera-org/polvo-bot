---
section: Fixes
issues: [389, 481]
---
**Codex's ChatGPT sign-in keeps working after its token is refreshed.** When Codex refreshed the
space's ChatGPT sign-in during a run, it could not save the new tokens next to the stored sign-in,
while ChatGPT had already retired the old refresh token. From then on every Codex run said "Codex
is not signed in" and the plugin page still said signed in, until someone signed in again. Runs
now let Codex save its refresh into the stored sign-in, and an existing install is mended by its
next run. If ChatGPT refuses the stored sign-in anyway (expired or revoked), the run's card now
says "Codex no longer accepts this space's ChatGPT sign-in … Sign in again", and the Codex plugin
page's check says the same until a new sign-in, instead of "signed in".
