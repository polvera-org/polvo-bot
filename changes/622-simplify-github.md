---
section: Setup and settings
issues: [622]
---
**Connecting GitHub is a token and a repository list.** Settings no longer has a GitHub row; the GitHub screen stays at `/settings/github`, named in the plugin's setup guide. On that screen each repository now lists only the automations of yours that watch it, with Pause while one does: the Auto review switch, the fix mode, the program picker, the per-repository Advanced settings (label filter, where fixes land, checks, who may answer, daily limits) and "Custom automation" with its Reset are gone, as the ready-made automations they set up went in 0.5.4. Connecting a token or listing the repositories installs nothing. The repository list's API answer says the same: each repository has `paused` and `automations`, and no `view`, `settings` or `automation`.
