---
section: Fixes
issues: [704]
---
**A copy of a skill keeps its support files.** Make a copy on a skill's page copied its name,
description and page only, so a copy whose page named `references/`, `scripts/` or `assets/`
files had none of them, and an agent following it looked for a script that was not there. The
copy now carries every support file of the original, checked with the same path rules as a new
skill.
