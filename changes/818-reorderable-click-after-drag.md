---
section: Fixes
issues: [818]
---
**Clicks right after dragging a tab or pane are no longer lost.** Dropping a dragged item left a
document-wide click guard armed for up to 100 ms, even after leaving the view or dropping onto
another pane, which could swallow an immediate click on another control. The guard now applies
only to the dragged item and clears on the next task and on unmount.
