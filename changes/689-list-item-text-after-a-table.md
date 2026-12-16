---
section: Fixes
issues: [689]
---
**The instructions and skill editor keeps text after a table or a code block in a list step.**
A sentence written in a numbered or bulleted step right after a table or a code block lost its
formatting on save: its `code` and emphasis came back with backslashes, and each save added
more. It now stays as written.
