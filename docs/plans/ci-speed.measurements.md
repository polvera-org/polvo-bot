# ci-speed: S3 and S6 measurements

Every number is from the homelab (12 cores, 46 GB, Node 26, Postgres 17.6 in `polvo-check-db`),
`POLVO_REQUIRE_TEST_DB=1`, vitest 3.2.7 run straight in the package (`npx vitest run`, no turbo
cache). Another agent shared the box: the 1-minute load is noted per run. Variants were run
back to back and alternated (A, B, A, B) so load drift hits both. The vitest `Duration` line is
quoted as wall (collect, tests); collect and tests are summed over workers.

Keep rule for S6 (from the step): a change stays only if it is 10 % or more faster over 2 runs
each and the suite is then green 3 times in a row (the design says 15 %). S3's changes are the
design's D12 and D13, kept on their acceptance checks.

## S3: api test harness

### Template database (D13), kept

Per-file setup, measured alone (5 files each, `zz-dbbench`, not committed):

| Per file | Before: create + `migrateAll` | After: `CREATE DATABASE … TEMPLATE` |
| --- | --- | --- |
| Setup | 323 ms (297-348) | 107 ms (97-117) |

The template itself migrates once per run in 279-425 ms (log line
`[api tests] template database polvo_tpl_… migrated in N ms`) and is dropped at teardown
(`… dropped`). Over about 45 files that saves about 10 s of worker time, 3-4 s of wall with 3
workers: real but small, because the landlord migration is only ~0.3 s. Whole api suite, before
and after, is inside the box's noise:

| api suite (`vitest run`, 3 workers) | Run 1 | Run 2 |
| --- | --- | --- |
| Before (b50cc45) | 161 s (collect 177, tests 279), load 3.2 | 195 s (collect 198, tests 359), load 5.0 |
| After (template) | 182 s (collect 194, tests 315), load 6.7 | 158 s (collect 182, tests 257), load 5.6 |

Checks: 3 runs at `--maxWorkers=4` (157 s, 117 s, 150 s), 0 `polvo_tpl_%` left after. A stale
template 7 h old was dropped by the next run; one 10 min old was left alone.

### Port race (D12), kept

`retryOnPortClash()` in `apps/api/test/e2e/support/stack.ts`. The api-e2e project (contract +
e2e) ran 10 times in a row at `--maxWorkers=4`: 10 green, 164/164 tests each, 0 `EADDRINUSE`
(59-97 s each).

### Import time ("collect")

One file importing the API's graph, cold (first file, transforms not yet cached) and warm
(second file in the same run, `--maxWorkers=1`), `zz-importprof` (not committed):

| Module | Cold | Warm |
| --- | --- | --- |
| better-auth | 621 ms | 577 ms |
| drizzle-orm | 445 ms | 438 ms |
| zod, fastify, pg, pino | 289 ms | 293 ms |
| @polvo/db | 857 ms | 483 ms |
| @polvo/engine | 1911 ms | 290 ms |
| @polvo/shared | 490 ms | 173 ms |
| src/app (routes) | 1855 ms | 362 ms |
| everything else | 1004 ms | 241 ms |
| **Total** | **~7.5 s** | **~2.9 s** |

About 1.3 s of the warm 2.9 s is third-party packages loaded natively by Node (plain
`node -e "await import('better-auth')"` takes as long), so nothing in our source is a single
heavy import to cut. With `isolate: true` every file pays the whole 2.9 s again; that is what
`isolate: false` (S6) removes.

## S6: vitest experiments

### api

| Variant | Run 1 | Run 2 | Verdict |
| --- | --- | --- | --- |
| Both projects, base | 161 s (collect 187), load 3.9 | 161 s (collect 185), load 9.5 | |
| `deps.optimizer.ssr` on better-auth, drizzle-orm, zod, fastify, pino | 166 s (collect 187), load 5.4 | 186 s (collect 204), load 6.6 | **Reverted**: no gain. The deps are external (loaded by Node), which the optimizer does not touch. |
| `api` project only, base | 87 s (collect 121), load 5.8 | 99 s (collect 122), load 7.0 | |
| `api` project only, `--no-isolate` | 54 s (collect 39), load 6.8 | 42 s (collect 23), load 7.3 | **-38 % / -58 %. Not yet kept**: the 3-green check could not run (the homelab went offline). |

The `--no-isolate` run 1 failure was `push-webpush.test.ts > checks a key pair`, which is not an
isolation leak: `generateVapidKeys()` (`apps/api/src/push/webpush.ts:71`) returns
`ecdh.getPrivateKey("base64url")`, which Node does not left-pad, so about 1 key in 256 is 31
bytes and `checkVapidKeys` refuses it. It can fail in any mode. Both base runs failed on the known
`children.test.ts` race, fixed on `feat/github-autofix`.

The candidate config, not committed: in `apps/api/vitest.config.ts`, project `api`,
`isolate: false`. No api (non-e2e) test file mocks modules, stubs globals or env, or writes
`process.env`; each file builds its own world (database, pool, data dir). `api-e2e` stays
isolated (process-wide pool per file).

### engine

| Variant | Run 1 | Run 2 | Verdict |
| --- | --- | --- | --- |
| base (`maxWorkers: 2`, forks, isolated) | 408 s (collect 150, tests 623), load 6.0 | not run | |
| `--no-isolate` | not finished | | pending |
| `--maxWorkers=3` | not run | | pending |
| `--pool=threads` | not run | | pending |

### ui, web

Not run (homelab offline).

### engine/db spaces (D13 "measure first")

Not measured yet (homelab offline).
