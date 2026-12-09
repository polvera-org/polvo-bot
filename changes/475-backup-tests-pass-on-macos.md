---
section: Contributing
issues: [475]
---
**The script tests pass on macOS again.** The backup tests run the archive step with GNU tar, as
the container does, on a Mac with Homebrew's `gtar`; the backup's own `find` uses only what BSD
find has too, and writes the same archive and messages as before. The tests of a Linux-only step
(the pre-release prune, the update helper's start-time check) run on Linux only.
