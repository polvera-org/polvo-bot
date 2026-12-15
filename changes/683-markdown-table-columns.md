---
section: Fixes
issues: [683]
---
**A Markdown table with an untitled column stays readable.** A column whose header cell was empty
could be squeezed to one or two characters, stacking its text one letter per line. Table cells now
keep a minimum width and wrap at spaces, and a table wider than its bubble scrolls sideways inside
its own themed scroller instead of widening the page. Tables in messages are drawn by the same
`Table` component as the rest of the app, so a wide table stays a table on a phone rather than
turning into unlabelled blocks.
