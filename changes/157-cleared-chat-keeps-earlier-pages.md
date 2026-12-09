---
section: Fixes
issues: [157]
---
**A cleared chat keeps the earlier messages you scrolled up to.** After `/clear`, every new message
or run made the chat look freshly cleared, so the pages you had loaded by scrolling up were
dropped and had to load again. The chat now counts as cleared only when you clear it.
