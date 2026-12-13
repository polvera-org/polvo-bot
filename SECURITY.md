# Security policy

Polvo runs coding agents on your own machine, holds your keys and logins, and asks you before
anything leaves the app. A hole in any of that matters. Thank you for reporting one carefully.

## How to report

**Do not open a public issue for a security problem.**

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a
vulnerability**. That creates a private security advisory only you and the maintainers can see.

Please include:

- what the problem is and what someone could do with it;
- the steps to reproduce it, or a proof of concept;
- the commit or version you tested, your operating system, and which harness (Claude Code or
  Cursor) and which `POLVO_ISOLATION` mode you ran;
- whether it has been shared anywhere else.

Never include a real secret in a report. Use a made-up value.

## What to expect

The project is young and has no dedicated security team, so we do not promise response times we
have not yet proven we can keep. A maintainer will acknowledge the report, work with you in the
private advisory, and credit you in the fix unless you ask us not to. Please give us a reasonable
time to fix the problem before you publish anything.

There is no bug bounty.

## Supported versions

Only the latest code on the default branch is supported. There are no maintained older releases
yet.

## What counts

We especially want to hear about:

- **Secret handling.** A stored key, token or login that reaches a model, a transcript, a run
  event, a log line, a tool result, a page, a command line or a browser. Weaknesses in how
  credentials are encrypted, or a way to decrypt one space's credential from another.
- **Sandbox escape.** An agent reading or writing outside the folders it was given, reaching
  another agent's memory, another space's files or the host's own configuration, or reaching the
  network when its run has network access switched off.
- **Authentication and authorisation.** Getting past sign-in, the one-owner rule, the setup
  token, the space check (`x-space-id`) or the CSRF check. Reading or changing another space's
  data.
- **Approval gates.** Publishing, sending, pushing or running a command that needs the owner's OK
  without getting it; doing something other than what the approval card showed; using one approval
  twice.
- **The tool proxy.** Calling a tool a run was not granted, using another run's token, or reaching
  the proxy from outside the machine.
- **Pages.** A built page that reaches the app's cookies, storage or API; a file that gets past
  deploy validation; a preview or live link that exposes more than its own page.
- **Prompt injection with a real effect.** Content from the web, a file or a message that makes an
  agent leak a secret or take an outward action without approval. Injection that only changes what
  an agent *says* is expected behaviour of language models and is not a vulnerability by itself.
- **Budgets.** A way to spend past a limit the owner set.
- **Untrusted pull requests.** With the GitHub plugin: pull request content that makes Polvo read
  outside the checkout, start a process, reach the network, post anything other than an escaped
  comment review, a marked escalation or a stacked fix PR, push outside `agent/*`, or skip
  reviewing someone else's commit.

## Out of scope

- **What development mode says it does not protect.** With `POLVO_ISOLATION=none`, agents run as
  your own OS user with your own login, with no separate user and no network filter. That is
  documented in [docs/dev.md](docs/dev.md), not a vulnerability. A way around the protections that
  mode *does* claim (the harness's own sandbox, the approval prompts, agents never seeing stored
  credentials) is in scope.
- Problems in Claude Code, Cursor, or another program Polvo starts. Report those to their makers.
  How Polvo configures them is in scope.
- Problems that need an attacker who already controls your OS user account or your database.
- Reports from automated scanners without a working example.
- Missing hardening with no concrete attack (a header, a rate limit), though we welcome these as
  ordinary issues.
- The accepted risks written down in the docs, such as data that can leave through a web search
  query ([docs/web-tools.md](docs/web-tools.md)).
- **Plugin declarations.** A plugin's `uses` is advisory by design: plugins run in the host
  process. A plugin reaching past it is not a vulnerability by itself. A way for an agent or a
  pull request to do so is in scope.

## How it is built

[docs/security.md](docs/security.md) explains the design: the two isolation modes, the threat
model for agents on untrusted pull requests, what is enforced in code and what is only declared,
the model proxy that keeps the model credential out of agents' environments (and its
`POLVO_MODEL_PROXY=off` fallback), and the known limits. The audits behind it are in
[docs/reviews](docs/reviews/).

## What has and has not been tested

So you know where to look: development mode on macOS is the setup that has been run the most.
The workspace container, with per-space OS users and an egress filter (`deploy/workspace`; on a
server install each harness run also in a Sandcrab sandbox, `POLVO_ISOLATION=sandcrab`), has tests
that are skipped on macOS; its README says what has been run.
The Cursor harness and the Slack plugin are less tested than the Claude Code harness, and the
GitHub plugin is tested against a fake GitHub; their READMEs say exactly what was verified.
