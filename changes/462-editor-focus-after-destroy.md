---
section: Fixes
issues: [462]
---

**The agent editor no longer shows "This view couldn't load" while an agent is deleted.** The
instructions field could be focused after its editor was torn down, and the error took down the
whole page; focusing a field whose editor is gone now does nothing.
