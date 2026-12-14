---
section: Chat
issues: [498]
---
**A compacted chat shows how much room it freed.** The line where a conversation was compacted now
reads like "136,307 → 28,400 tokens": the whole conversation before and after, counted the same
way, with "~" where the program only estimated the after. Where a count was not reported, the line
says nothing about it. When Polvo had to sum up a chat itself because the program could not
compact its own, a short note under the line says so.
