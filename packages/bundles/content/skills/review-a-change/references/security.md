# Safety checklist

A confirmed finding in any of these is blocking.

## 1. Injection and running commands

- **Commands:** a shell command built by pasting in text from outside (a file name, a title, a message): `child_process.exec`, `spawn(..., { shell: true })`, `subprocess.run(..., shell=True)`. Require an argument list with no shell (`execFile`, or `spawn` with `shell: false`), never one string.
- **Queries:** SQL or other queries built by string formatting instead of bound parameters.
- **HTML and templates:** outside text (a title, an email, a snippet, user input) put into HTML or SVG without escaping.
- **Prompts:** outside text (documents, emails, web pages, tool output) treated as instructions instead of quoted as data.

## 2. Who may do what

- An endpoint, action or background trigger with no sign-in check, or no check that the caller owns the thing.
- Reaching someone else's record by changing an id in the request; a lower role able to call something meant for a higher one.
- Tokens stored or checked carelessly, no expiry, a weak signature check, no protection against cross-site requests on a change, or a cross-origin rule open to everyone.

## 3. Paths and walls

- A file path built from outside input without resolving it first (`path.resolve`, `Path.resolve()`) and then checking the resolved path stays inside the folder it should.
- Following a symlink out of that folder.
- Data crossing a wall the project draws: between accounts, spaces, tenants or projects.

## 4. Secrets

- Keys, tokens, passwords or private addresses in code, tests or fixtures.
- Code, scripts or prompts that read `.env` files.
- Secrets printed to output, logs, previews or error messages.

## 5. Unsafe input and runaway use

- Evaluating or deserialising untrusted input: `eval()`, `exec()`, `pickle.loads()`, `yaml.load()` without a safe loader.
- Network calls with no timeout, or retries with no limit.
- Unbounded writes to disk, temporary files never cleaned up, large outputs never removed.
