# Spike: the Rust `qmd` on Linux, BM25 only

Run on 26 November 2026, for phase 0 of [agent-memory.design.md](../plans/agent-memory.design.md)
(sections 3.2 to 3.4). A time-boxed spike with a throwaway container and no product change. It
answers: can the Rust port be built for the workspace image, how fast is BM25 indexing and search
over a few hundred notes, can each space keep its own index under its HOME, and does it stay off
the network.

Marks: **[ran]** observed in this spike; **[read]** read in the project's source, changelog, docs
or the binary's strings, not executed.

## Short answer

- It builds on Debian 12 from source, in 4 to 10 minutes on 8 arm64 cores. The released Linux
  binaries do not run on Debian 12 (they need glibc 2.39). **[ran]**
- BM25 over 300 notes: about 30 ms per search and 20 to 50 ms per update, under 16 MB of memory,
  with no network and no model on disk. **[ran]**
- One index per HOME works, with `XDG_CACHE_HOME` and `XDG_CONFIG_HOME` honoured. Two HOMEs never
  saw each other's notes. **[ran]**
- The project moved under us. The design's "Rust `qmd` 0.3.2" is the old line. The same author
  rewrote it as 0.6.0 and renamed it `meme` 1.0.0 on 7 and 8 November 2026. **[read]** Both were
  measured. If we adopt it, adopt `meme` 1.0.0, built from source, called with `--index`. Reasons in
  "Which one".

## The two programs

| | `qmd-cli` 0.3.2 | `meme-bin` 1.0.0 |
| --- | --- | --- |
| What it is | The version on the development Mac. Last release February 2026 | Ground-up rewrite as a port of `tobi/qmd` 2.8.3 (0.6.0), then renamed. Maintained, last push today |
| Binary name | `qmd` | `meme` |
| Repository | crates.io `qmd-cli`, `qmd` | `github.com/qntx/meme`, crates.io `meme-bin`, `meme`, `meme-mcp` |
| Licence | MIT OR Apache-2.0 | MIT OR Apache-2.0; upstream `tobi/qmd` MIT text shipped |
| Index file | `~/.cache/qmd/<name>.sqlite` | `~/.cache/meme/<name>.sqlite` |

Marks: **[read]** crates.io metadata, the changelog, the licence files.

The Node `tobi/qmd` was not measured: a Rust build succeeded, so it was not needed.

## 1. Build and install on Linux

Environment: Docker Desktop on an arm64 Mac, 8 vCPU, 8 GB. Image `rust:slim-bookworm` (Debian 12,
glibc 2.36, the workspace image's base), rustc 1.100.0. `cargo install --locked`, release profile,
cold registry. **[ran]**

| | `qmd-cli` 0.3.2 | `meme-bin` 1.0.0 |
| --- | --- | --- |
| Build time, 8 vCPU arm64 | 249 s | 596 s |
| Crate download (registry, deleted after) | 278 MB | 285 MB |
| Binary, as installed | 16.4 MB | 28.1 MB |
| Binary, after `strip` | 12.5 MB | 22.1 MB |
| Shared libraries | libstdc++, libgcc_s, libm, libc, **libgomp** | libstdc++, libgcc_s, libm, libc |
| Highest glibc symbol | 2.34 | 2.34 |

Marks: **[ran]**, from `ldd` and `objdump -T`.

Build needs, beyond the Rust toolchain: `cmake`, `clang`, `libclang-dev`, `g++`, `make`. Both
programs compile llama.cpp, and it cannot be switched off: `meme-bin` turns on the `llama` feature
of `meme` with no way out, `qmd` 0.3.2 depends on `llama-cpp-2` unconditionally. **[read]** Cargo.toml
of each crate. Those packages added 738 MB to the build image. **[ran]** None of it is needed at run
time, so it belongs in a builder stage, with only the binary copied out.

Run time in the workspace image: `libstdc++6` is in Debian slim already; `libgomp1` (0.3.2 only)
comes with `build-essential`, which the `base` stage installs. **[read]**
`deploy/workspace/Dockerfile`.

Released binaries, from the GitHub releases, sha256 checked against the published files: **[ran]**

| Asset | Size | Runs on Debian 12? |
| --- | --- | --- |
| `meme-1.0.0-aarch64-unknown-linux-gnu` | 19.4 MB | No: `GLIBC_2.38` and `GLIBC_2.39` not found **[ran]** |
| `meme-1.0.0-x86_64-unknown-linux-gnu` | 21.9 MB | No: needs `GLIBC_2.39` **[read]** `objdump -T` |
| `qmd-0.6.0-aarch64-unknown-linux-gnu` | 19.3 MB | No, same error **[ran]** |
| `qmd-0.6.0-x86_64-unknown-linux-gnu` | 21.5 MB | No: needs `GLIBC_2.39` **[read]** |

The changelog's "Unreleased" section says the next release links against glibc 2.28 and is
smoke-tested on an old distribution. **[read]** Until that ships, building from source is the only
way into our image.

Not measured: the amd64 build time. The server has 2 CPUs; expect it to be several times slower
than the numbers above. Building it in CI or on a bigger box and copying the binary avoids that.

## 2. Speed, BM25 only

Synthetic notes: 300 markdown files in 6 folders, 1.0 MB in total, 3.4 KB average, with front
matter, from a 50-word vocabulary. A second set of 3,000 files (10 MB) for scale. Times are the
average of 20 runs of the whole process (10 for 3,000 notes), measured with `date +%s%N`. Memory
is the peak RSS from `/usr/bin/time`. **[ran]**

300 notes:

| Step | `qmd` 0.3.2 | `meme` 1.0.0 |
| --- | --- | --- |
| First index (`collection add` indexes at once) | 0.36 s, 11 MB | 0.06 s, 16 MB |
| `update`, nothing changed | 23 ms, 9 MB | 53 ms, 14 MB |
| `update`, one file changed | 0.02 s, 9 MB | 0.02 s, 14 MB |
| `update` after deleting the sqlite file | 0.33 s, 11 MB | 0.07 s, 16 MB |
| `search "backup postgres"` | 31 ms, 9 MB | 27 ms, 15 MB |
| `search` on a rare word | under 10 ms | 14 ms, 14 MB |
| `get <path>` | not timed | 13 ms |
| Index file | 3.0 MB | 3.1 MB |

3,000 notes:

| Step | `qmd` 0.3.2 | `meme` 1.0.0 |
| --- | --- | --- |
| First index | 3.2 s, 12 MB | 5.6 s, 17 MB |
| `update`, nothing changed | 0.10 s | 424 ms (avg of 10), 15 MB |
| `update`, one file changed | 0.14 s | 0.76 s |
| `search "backup postgres"` | 0.53 to 0.97 s, 10 MB | 60 ms, 16 MB |
| `search` on a rare word | 40 to 60 ms | 30 ms |
| Index file | 29.7 MB | 29.7 MB |

The small vocabulary makes every common word match every note. That is a worst case for the
common-word search, and it is why 0.3.2 slows to near a second at 3,000 notes. Real notes have
rarer words.

**Is `update` incremental?** In what it writes, yes; in what it reads, no. After one change both
report "1 updated, 299 unchanged". But a no-change `update` still opens all 300 files (`strace`
counted 300 `openat` on the notes for each program), so it rereads and hashes every file. The cost
grows with the folder, not with the change: fine at hundreds of notes, close to half a second for
`meme` at 3,000. **[ran]**

A new word written to a note was found by `search` right after the next `update`. **[ran]**

## 3. Where the index lives

All tested by running, with `HOME` set per test. **[ran]**

| Setting | `qmd` 0.3.2 | `meme` 1.0.0 |
| --- | --- | --- |
| Default | `$HOME/.config/qmd/index.yml`, `$HOME/.cache/qmd/index.sqlite` | `$HOME/.config/meme/index.yml`, `$HOME/.cache/meme/index.sqlite` |
| `XDG_CACHE_HOME`, `XDG_CONFIG_HOME` (with `HOME` pointing nowhere) | Honoured, both | Honoured, both |
| Config folder variable | `QMD_CONFIG_DIR` moves the config only; the index stays in the cache folder | `MEME_CONFIG_DIR` moves the config; `QMD_CONFIG_DIR` is ignored |
| Index file variable | none | `INDEX_PATH`; its folder must exist, else "unable to open database file" |
| Named index | `qmd index other` prints "Switched to index: other", but the next command still writes `index.yml` and `index.sqlite`. It does not persist | `--index other` on each command writes `other.yml` and `other.sqlite`, and search returns only that index |

Isolation: HOME A indexed the "alpha" notes, HOME B the "bravo" notes, under the same root user.
From A, `search bravo` returned nothing; from B, `search alpha` returned nothing; each found its
own. Same result for both programs. **[ran]** In production the spaces also have different uids, so
file permissions add a second wall.

**A trap in `meme`:** it looks for a project-local `.meme/` folder in the current directory and
every parent, and if it finds one it uses that index instead of the one in HOME, silently.
From a directory under a folder made by `meme init`, `search` returned nothing and `status` named
the local index. `--index index` on the command line overrides it; `INDEX_PATH` does not. **[ran]**
`qmd` 0.3.2 ignores a `.qmd/` folder in the current directory. **[ran]** So agents should call
`meme --index <name> search ...` and `meme --index <name> get ...`, not bare `meme search`. A local
config can also carry update hooks and model URLs; the changelog says they run only after
`meme trust`. **[read]**

## 4. Network, models, memory

- The container ran with `--network none` for every measurement above. `collection add`, `update`,
  `search` and `get` all worked. **[ran]**
- `strace -e trace=network` on `search` and `update` showed only a local `socketpair` (signal
  handling), no internet socket. **[ran]**
- No `.gguf` file and no `models` folder were ever created. `meme vsearch` without models prints
  "No results found"; `qmd vsearch` prints "Embedding model not found". Neither tried to download.
  **[ran]** Downloads happen only on `meme pull`, `meme embed` or `meme query`. **[read]** docs.
- Peak memory: 9 to 17 MB for every BM25 command, at 300 and at 3,000 notes (tables above). **[ran]**

## 5. Fit

| Concern | Finding |
| --- | --- |
| Licence | MIT OR Apache-2.0, upstream MIT. No problem. **[read]** |
| Telemetry | None found. The only hosts in the binaries' strings are Hugging Face (models), `hf-mirror.com` and issue-tracker links; "telemetry" appears 0 times. **[read]** strings |
| Writes outside its folders | None. After `collection add`, `update`, `search` and `get`, the only new files were the config and the sqlite file under the HOME used. It writes nothing into the notes folder. **[ran]** `find -newer` over the root filesystem |
| Read commands write | `meme status` on an empty HOME creates `index.yml` and an empty `index.sqlite`. The run user must own its cache folder. **[ran]** |
| Daemon | Not needed. Every command is one process that exits; nothing was left running. `meme mcp --http --daemon` exists but is opt-in. **[ran]**, **[read]** |
| Build weight | llama.cpp is always compiled, even for BM25 only: 4 to 10 minutes and 738 MB of build tools in a builder stage. **[ran]** |
| Release binaries | Need glibc 2.39, so not usable on Debian 12 until the next release. **[ran]** |
| Churn | 0.3.x to 0.6.0 to `meme` 1.0.0 in one week of November, each breaking names, paths or index format. Pin the version. **[read]** changelog |
| `qmd` 0.3.2 | Abandoned line, no persistent named index, needs `libgomp`, common-word search near 1 s at 3,000 notes. **[ran]** |

## Which one

`meme` 1.0.0. It is the maintained line, its search stays fast as notes grow, `--index` gives a
named index per command, and `XDG_*` puts it under the space's HOME. Its costs are the longer
build, the 22 MB binary, the `.meme/` lookup (always pass `--index`), and an `update` that rereads
every file. For the design this changes the names: the commands become
`meme --index <name> search` and `meme --index <name> get`, and the cache folder is
`$XDG_CACHE_HOME/meme`.

## What was cleaned up

The throwaway image (`polvo-qmd-spike`), its two containers (same prefix) and the build-cache
records of that one build (including the `rust:slim-bookworm` layers it pulled) were removed at
the end. Synthetic notes lived in a temporary folder outside the repository.
