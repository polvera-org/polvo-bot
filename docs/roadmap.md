# Roadmap

What comes next, in rough order. Nothing here is a promise or a date. Open an issue to propose a
change.

## Near term

### One-command install

One line, copied from the landing page, installs Polvo on your own computer or server:

```sh
curl -fsSL https://<landing page>/install.sh | bash
```

The script does the whole job and says what it is doing at each step:

1. **Detects the system**: operating system and processor (for example `darwin_arm64`).
2. **Finds the newest release** on GitHub.
3. **Downloads it and checks the checksum** before anything is unpacked.
4. **Checks what Polvo needs.** A container runtime is required (Docker Desktop, Colima, Docker
   Engine, Podman and others work). If none is there, the script says so, explains the choices,
   and installs the one you pick only on a yes. Nothing is installed without that answer.
5. **Installs Polvo and starts it** as background services, so the web app is ready to open.
6. **Prints the result**: where it was installed, the address of the web app and the next command
   to run.

Rules for the script:

- It installs a published release with a checked checksum, never an unreleased build.
- It asks before it installs anything that is not Polvo, and before any step that needs
  administrator rights.
- Running it again is safe: it upgrades or repairs, and does not touch your data.
- It ends with one clear line, either success with the address or the step that failed and why.

For now the result is background services used through the web app. A desktop app may start here
later.

Most of this already exists. `deploy/workspace/install.sh` detects the platform, asks before it
installs a container runtime, checks release files against their sums, and repairs, upgrades or
uninstalls; `polvo upgrade` and `polvo rollback` are in `deploy/workspace/polvo` (see
`deploy/workspace/README.md`). The one-line install wraps them. What is still missing:

- hosting `install.sh` behind the `curl` one-liner on the landing page;
- looking up the newest release, so no version has to be given;
- a short message at each step and the one clear closing line;
- a published release and image to install (none is published yet).

### The agent's computer

Agents work in their own computer with real `git` and `gh`, in place of a long list of special
tools; every harness that can work without asking gets it (Claude Code, Codex, Antigravity,
crabagent on its default backend; pi not yet, #345). A pull request is the place where you review;
the merge is yours. Later steps move the agents into
a box of their own, apart from the app and its secrets (the Sandcrab sandbox), and let you approve
the system packages an agent asks for. Until then, Codex and Antigravity agents that work without
asking can read the space's own sign-ins.

## Later

- A desktop app.
- Linux and Windows as tested platforms.
