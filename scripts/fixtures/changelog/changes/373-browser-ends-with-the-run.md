---
section: Agents
issues: [373]
---
**A run's browser ends with the run.** A browser an agent leaves open (`agent-browser` and its
Chrome, a few hundred MB) used to keep running after the run, and the next run in the same slot
found its page, cookies and storage. Each run now has its own browser socket dir
(`POLVO_RUN_ID`), and when a run ends polvo closes the browser in it, stops whatever would not
close, and removes the dir, for every harness, before the slot is free for the next run. A
computer run is also told to close the browser when done.
