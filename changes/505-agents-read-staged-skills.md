---
section: Fixes
issues: [505]
---

An agent can read its own staged skills again. Skills polvo stages for ACP agents sit under a `.agents` folder, so reading one was refused as a control file; reads there are allowed now and writes stay refused. When pi refuses a tool call, the model is told why.
