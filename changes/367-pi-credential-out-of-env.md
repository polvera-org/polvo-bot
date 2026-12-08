---
section: Agents
issues: [367]
---
**pi's commands can no longer read the model credential.** A pi run's model proxy token, or its
provider key when it runs without the proxy, was in pi's environment, which every command the
agent ran could print, and could spend through. It now reaches pi in a file that polvo's gate
extension reads and removes when pi starts, before any command runs, and the gate adds it to
each of pi's model requests itself; pi's environment, models.json and its commands never hold it.
A live test with no model spend has a command look for the token in its environment, in pi's and
in every process's it can read, and find it nowhere, while both model requests carry it.
