# What to try on each surface

Match the checks to what the change exposes.

## Command-line tools and scripts

- Run `--help`: it exits 0 and the usage text is right.
- Run the normal case with real sample input. For a script meant to work anywhere, copy it to an empty scratch folder and run it there, to prove it needs nothing from the repository around it.
- Bad arguments, a missing file, broken JSON or YAML, odd numbers: a clear message on stderr and a non-zero exit code, not a raw stack trace.
- Nothing stray left behind: no new files in the working folder, no secrets in the output.

## APIs and local servers

- Start it on a free local port, wait until it answers its health check, and stop it when done.
- Use real requests: the normal answer (200, 201), no sign-in (401), not allowed (403), bad input (400 or 422), missing thing (404).
- Check the shape of each response, its content type and its error format, and read the server's log for unhandled errors.

## Pages and web apps

- Open it in a real browser (`agent-browser`). No console errors and no uncaught page errors.
- Desktop (1280 by 800) and phone (390 by 844): nothing cut off, no sideways scroll, no missing images or fonts.
- Light and dark: text readable everywhere, and every hover readable against the selected or active state next to it.
- Use it: click through the real flow, submit a form with good and bad input, move with the keyboard, see the error states.

## Background jobs, pipelines and webhooks

- Trigger a real run with sample input and check the saved result and the log.
- Send the same input twice: no duplicate rows, no double sends, no crash.
- Send input with a missing or malformed field: it is refused or parked cleanly, and the rest keeps working.
