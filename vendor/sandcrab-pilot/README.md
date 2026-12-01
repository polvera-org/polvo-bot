# Sandcrab SDK, vendored for the pilot

`sandcrab-sdk-0.1.0.tgz` is the Sandcrab TypeScript SDK (`@sandcrab/sdk`) as an npm tarball.
Sandcrab's release 0.1.0 does not publish the SDK (not on npm, not among the release's files), so
the tarball is kept here until it does.

| | |
| --- | --- |
| SHA-256 | `afabac6fa3e8d8fe54fa2037bdfa717dd48f29369b31cacbe24159c138115901` |
| Matches | Sandcrab release 0.1.0 (tag `v0.1.0`, commit `0eb238b`), server API 1.0 (compared 2026-12-01) |
| Source | Sandcrab's `sdk/typescript`, with the source fix `f13cd40` included |

How it was compared with 0.1.0:

- `schema/server-api.schema.json` in the tarball is byte for byte the one at the tag, in
  `sdk/typescript/schema/` and in `crates/sandcrab-protocol/tests/snapshots/` (SHA-256
  `ea1e5d705beb6091529759847244845dd4ad08ca25fca563a4c176cf5c972068`).
- Between `f13cd40` and the tag, nothing under `sdk/typescript/` changed but its README, and
  nothing under `crates/sandcrab-protocol/`.
- `API_VERSION` and `MIN_SERVER_API_VERSION` in the tarball are both `"1.0"`, the tag's
  `API_VERSION`.
- The tarball's `package.json` differs from the tag's only in what `pnpm pack` drops or moves
  (`prepack`, `packageManager`, key order).

The version string did not change across the last source fix, so check the hash, not the version:

```
shasum -a 256 vendor/sandcrab-pilot/sandcrab-sdk-0.1.0.tgz
```

The tarball was not rebuilt from the tag and compared byte for byte.
