---
section: Security
issues: [406]
---
**A key's new secret is recorded in the audit log, and proxy settings stay on keys the proxy
serves.** Replacing a key's secret now leaves a `credential.updated` row, as a change of its
domains or proxy settings does, naming the fields changed and never the secret. The row is written
with the change itself, so one is never saved without the other, and two changes to a key at the
same time no longer undo each other's settings. Proxy settings on a key that is not an OpenRouter
or OpenAI key are refused with a 400: no run ever gets such a key through the proxy, so the limits
would limit nothing. A provider's key that has proxy settings keeps that provider's domains, or
drops its settings in the same change.
