---
section: Security
issues: [449]
---
**A link in a memory folder no longer lets an edit through unasked.** Agents may edit their own
memory folder and the space's shared folder without a question. A file there that is a link to a
file of the checkout used to count as a memory file too; now the edit is judged by where it lands,
so it is asked like any other change. A memory folder that sits under a linked path still holds its
own files.
