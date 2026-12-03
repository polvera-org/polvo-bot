# Notifications

Polvo can tell you on your phone or computer when something needs you, even with the app closed.
It uses the browser's own notifications (Web Push), so there is no app to install from a store.

The first part of this page is for everyone. The second is for whoever runs the server.

## Turning them on

Open **Settings › Notifications** on each device you want them on. The **This device** section
says where that device stands:

| What it says | What to do |
| --- | --- |
| **Off** | Choose **Turn on notifications**. Your browser asks first; say Allow |
| **On** | Nothing. **Turn off for this device** stops them here |
| **Add Polvo to your Home Screen first** | You are on an iPhone or iPad in a Safari tab. See below |
| **Blocked** | You said no to the browser once. Allow notifications in the browser's site settings (on an iPhone: Settings › Notifications › Polvo), then come back |
| **Not in this browser** | This browser cannot receive them. Try Safari on an iPhone, or Chrome, Edge or Firefox |
| **Off on this server** | The server has no notification keys yet. Ask whoever runs it (see [For admins](#for-admins)) |

### On an iPhone or iPad

Apple only sends notifications to a web app that is on the Home Screen. So:

1. Open Polvo in **Safari**.
2. Tap **Share** (the square with an arrow), then **Add to Home Screen**, then **Add**.
3. Open Polvo **from the Home Screen icon**, not from Safari.
4. Go to **Settings › Notifications** and choose **Turn on notifications**.

The phone has to reach Polvo at an `https://` address for this to work. A server installed from
[deploy/workspace](../deploy/workspace/README.md) behind an HTTPS proxy (tailscale serve, Caddy)
has one. The development stack on your Mac
(`http://localhost:4410`) works in that Mac's own browser, but a phone cannot use it.

## What notifies

**Tell me when** has two switches. They apply to every device at once, straight away.

- **Something needs your OK.** An agent asks before a step, an automation waits for your
  approval, or a pull request needs a person (a [GitHub escalation](github.md#escalations)).
  This one comes wherever you are, even with Polvo open.
- **A task is done or failed.** An agent finished, failed, ran out of time, or stopped at a
  spending or step limit. This one comes **only when Polvo is not open on any of your screens**.
  A task you stopped yourself, or one a restart ended, does not notify. A routine's turn in your
  chat with an agent that ends well notifies unless its step has "Notify me when it is done"
  switched off (the hourly Work loop has it off; the Morning brief, and any step made before the
  switch existed, notify). One that fails or stops at a limit always does.

What a notification holds: a name and a short line, such as "Reviewer needs your OK" and "Fix on
acme/app#45". Never the content of a chat, a command, a file or a secret. Tapping it opens the
right conversation or automation run, in the right space.

So a busy moment does not bury you:

- Repeats of the same thing within a minute are folded into one.
- At most 8 notifications a minute reach you.
- A newer notification about the same conversation replaces the older one on the device.
- A question that expired is not delivered late.

## Your devices

**Devices** lists every browser that gets notifications, with when it was added and when the
last one arrived. Remove one you no longer use with its bin button. A device that the browser
vendor reports as gone is removed by itself.

**Send a test** sends one notification to every device on the list, past the switches and
limits. A toast says how many devices it reached. It should arrive in a few seconds.

## For admins

Notifications are off until the server has a **VAPID key pair**: the keys that prove to Apple's,
Google's and Mozilla's push services that a notification comes from your server.

Three environment variables, **all three or none**:

| Variable | What it is |
| --- | --- |
| `POLVO_VAPID_PUBLIC_KEY` | The public key, base64url, 87 characters |
| `POLVO_VAPID_PRIVATE_KEY` | The private key, base64url, 43 characters. A secret |
| `POLVO_VAPID_SUBJECT` | A contact the push services may use: a `mailto:` address or an `https://` URL |

With none of them, push is off and the screen says "Off on this server". With one or two, or keys
that are not a pair, or a subject that is neither `mailto:` nor `https://`, the server refuses to
start and names the problem.

### Make the key pair once

On an install (`deploy/workspace`), from its folder:

```sh
docker compose exec -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs vapid-keys
```

In development, from the repository:

```sh
pnpm --filter @polvo/api polvo vapid-keys
```

It prints three lines, `POLVO_VAPID_PUBLIC_KEY=…`, `POLVO_VAPID_PRIVATE_KEY=…` and
`POLVO_VAPID_SUBJECT=mailto:you@example.com`. Put them in the server's environment (on an
install, its `polvo.env`; in development, `~/.polvo-dev-stack/polvo.env` with `pnpm dev:stack`, or
`apps/api/.env` by hand), change the subject to your own
contact, and restart the server (on an install, `bin/polvo restart`).

### Keep the keys

**Make the pair once and keep it.** Every phone that turned notifications on is tied to the
public key it saw. A new pair silently breaks all of them: they stop receiving anything, and each
one has to turn notifications off and on again. So:

- back the keys up with the rest of the server's secrets;
- never regenerate them on an update or a reinstall;
- treat the private key as a secret: whoever has it can send notifications that look like yours
  to devices that subscribed.

### Test from the host

On an install, from its folder, as `polvo` inside the running container:

```sh
docker compose exec -u polvo workspace node /opt/polvo/current/apps/api/bin/polvo.mjs push-test --email <email>
```

It sends a test to every device of that account. In development:
`pnpm --filter @polvo/api polvo push-test --email <email>`.

### How it works, briefly

- The browser subscribes with its vendor's push service and gives Polvo the address. Polvo only
  accepts addresses at the known push services, over `https`.
- The server listens for three kernel events (`approval.requested`, `run.finished` and
  `review.requested`), decides whether and what to tell, and sends an encrypted message (RFC 8291)
  signed with the VAPID key (RFC 8292). No third-party library is involved: the code is in
  `apps/api/src/push/`.
- The open app tells the server it is in view every so often, which is how "only when Polvo is
  not open" works. After 90 seconds without that, you count as away.
- The service worker (`apps/web/public/sw.js`) shows the notification and opens the link.
