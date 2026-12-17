---
section: Security
issues: [761]
---
**Runs can reach machines you name, on your own network and on other ports.** List them in
`polvo.env` as `POLVO_EGRESS_TRUSTED_HOSTS=10.0.0.5:22,build.example.com:2222` (`[IPv6]:port` for
IPv6; one port per entry, no wildcards). Every run may then open a connection to exactly those
hosts and ports through the egress proxy, with its network on or off, private and tailnet
addresses included when the address itself is listed (a tailnet machine by its `100.x` address).
Loopback and link-local stay refused, so an ssh tunnel ending on the server's loopback is not
reachable this way, and everything not listed is refused as before. A bad entry is a warning at
start and is ignored. Runs are told the list and how to ssh through the proxy. **Settings ›
Security** shows the list to the space's owner, read-only. What it gives up: a run tricked by
what it reads can reach every listed host on its listed port.
