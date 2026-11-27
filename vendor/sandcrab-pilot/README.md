# Sandcrab SDK, vendored for the pilot

`sandcrab-sdk-0.1.0.tgz` is the Sandcrab TypeScript SDK as an npm tarball. Sandcrab does not publish
the SDK yet, so the tarball is kept here until it does.

| | |
| --- | --- |
| SHA-256 | `afabac6fa3e8d8fe54fa2037bdfa717dd48f29369b31cacbe24159c138115901` |
| Source | Sandcrab, with the source fix `f13cd40` included. Its schema hash equals that of Sandcrab `main` at `6d992dc` (compared 2026-11-26) |

The version string did not change across the last source fix, so check the hash, not the version:

```
shasum -a 256 vendor/sandcrab-pilot/sandcrab-sdk-0.1.0.tgz
```

The tarball was not rebuilt from source and compared byte for byte.
