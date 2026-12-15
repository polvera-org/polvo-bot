---
section: Setup and settings
issues: [627]
---
**A GitHub repository can be added by its address.** "From GitHub" in "Add a folder" used to list
only the repositories of the account behind the GitHub token, and made you pick one of them. It
now takes a pasted address, `https://github.com/owner/repo` or `git@github.com:owner/repo.git`,
and a public repository needs no GitHub connection: polvo copies it over HTTPS. The connected
account's repositories are still there to pick from. An address that names no repository is
refused before anything is saved, and a private or missing repository says so and how to copy a
private one.
