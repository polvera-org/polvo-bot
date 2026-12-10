---
section: Fixes
issues: [505, 491, 501]
---

An agent can read its own skills and its home folder again, and pi's refusals say why. Skills polvo stages for ACP agents sit under a `.agents` folder, so reading one was refused as a control file; reads there are allowed now and writes stay refused. The agent's home folder belongs to the run user, so the host could not look inside it and refused every path there as one it cannot follow; such a path is now judged as written (a write is asked, a read is allowed, control folders stay refused). pi's gate passes the reason to the model with the refusal.
