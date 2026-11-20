#!/usr/bin/env bash
# release-assets.sh: the files a release attaches for install.sh's `--source release`, built from
# this clone (README.md in this folder, "Releases"). .github/workflows/image.yml runs it once the
# image is published, then signs the result (a GitHub artifact attestation) and attaches it to a
# draft release; the stub tests (scripts/workspace-install.test.mjs) run it too.
#
#   deploy/workspace/release-assets.sh <version> <sha256:digest> <out dir>
#
# Writes into <out dir> (which must not exist):
#   the nine files install.sh ships (its SHIPPED_FILES), install.sh stamped with
#     DEFAULT_VERSION=<version>        what it installs by default
#     DEFAULT_DIGEST=<digest>          the image it pins when no --digest is given
#     RELEASE_SUMS="<sha256>:<file> ..." the sha256 of the eight other files, so the one file a
#                                      user fetched over TLS anchors the rest
#   SHA256SUMS                         sha256 of all nine, in `sha256sum` format
# Nothing here signs or uploads; the workflow does.
set -euo pipefail
umask 022

die() {
  printf 'release-assets: ERROR: %s\n' "$*" >&2
  exit 1
}

[ $# -eq 3 ] || die "usage: release-assets.sh <version> <sha256:digest> <out dir>"
version=$1
digest=$2
out=$3
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "\"$version\" is not a version like 1.2.3"
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || die "\"$digest\" is not sha256:<64 hex>"
[ ! -e "$out" ] || die "$out exists; give a new folder"

root=$(cd "$(dirname "$0")/../.." && pwd)
[ -f "$root/deploy/workspace/install.sh" ] || die "run it from a polvo clone"
api=$(sed -n 's/^const API_VERSION = "\([^"]*\)";$/\1/p' "$root/apps/api/src/compose.ts")
[ "$api" = "$version" ] || die "version $version is not the clone's API_VERSION ($api)"

sha256_of() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

files=$(sed -n 's/^SHIPPED_FILES="\(.*\)"$/\1/p' "$root/deploy/workspace/install.sh")
[ -n "$files" ] || die "SHIPPED_FILES not found in install.sh"

mkdir -p "$out"
sums=""
for f in $files; do
  case $f in
    backup.sh | restore.sh) src=$root/deploy/homelab/$f ;;
    *) src=$root/deploy/workspace/$f ;;
  esac
  cp "$src" "$out/$f"
  [ "$f" = install.sh ] || sums="$sums $(sha256_of "$out/$f"):$f"
done
sums=${sums# }

# Each of the three lines exists exactly once in install.sh; the stamp is checked afterwards.
VERSION="$version" DIGEST="$digest" SUMS="$sums" awk '
  /^DEFAULT_VERSION=/ { print "DEFAULT_VERSION=" ENVIRON["VERSION"]; n++; next }
  /^DEFAULT_DIGEST=/ { print "DEFAULT_DIGEST=" ENVIRON["DIGEST"]; n++; next }
  /^RELEASE_SUMS=/ { print "RELEASE_SUMS=\"" ENVIRON["SUMS"] "\""; n++; next }
  { print }
  END { if (n != 3) exit 1 }
' "$root/deploy/workspace/install.sh" >"$out/install.sh" || die "install.sh lacks DEFAULT_VERSION, DEFAULT_DIGEST or RELEASE_SUMS"
grep -qx "DEFAULT_VERSION=$version" "$out/install.sh" && grep -qx "DEFAULT_DIGEST=$digest" "$out/install.sh" ||
  die "stamping install.sh failed"
chmod 0755 "$out/install.sh" "$out/polvo" "$out/backup.sh" "$out/restore.sh"

(
  cd "$out"
  for f in $files; do printf '%s  %s\n' "$(sha256_of "$f")" "$f"; done
) >"$out/SHA256SUMS"
printf 'release-assets: %s for polvo %s (image %s)\n' "$out" "$version" "$digest"
cat "$out/SHA256SUMS"
