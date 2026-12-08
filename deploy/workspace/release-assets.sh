#!/usr/bin/env bash
# release-assets.sh: the files a release attaches for install.sh's `--source release`, built from
# this clone (README.md in this folder, "Releases"). .github/workflows/image.yml runs it once the
# images are published (.github/workflows/prerelease.yml for a pre-release build), then signs the
# result (a GitHub artifact attestation) and attaches it to a release; the stub tests
# (scripts/workspace-install.test.mjs) run it too.
#
#   deploy/workspace/release-assets.sh <version> <sha256:digest> <sha256:sandbox digest> <out dir>
#
# <digest> is polvo's image (ghcr.io/polvera-org/polvo), <sandbox digest> the sandbox template
# image (DEFAULT_SANDBOX_IMAGE in install.sh). Writes into <out dir> (which must not exist):
#   the files install.sh ships (its SHIPPED_FILES), from this folder;
#   the Sandcrab files (its SANDCRAB_FILES), from deploy/sandcrab/ under flat asset names;
#   install.sh stamped with
#     DEFAULT_VERSION=<version>          what it installs by default
#     DEFAULT_DIGEST=<digest>            the image it pins when no --digest is given
#     DEFAULT_SANDBOX_DIGEST=<sandbox digest>  the template image a sandboxed install pins
#     SANDCRAB_VERSION, SANDCRAB_ARCHIVE, SANDCRAB_SHA256  from deploy/sandcrab/sandcrab.pin
#     RELEASE_SUMS="<sha256>:<file> ..." the sha256 of every other file above, so the one file a
#                                        user fetched over TLS anchors the rest
#     (DEFAULT_SANDBOX_IMAGE is install.sh's own constant, kept as it is)
#   SHA256SUMS                           sha256 of all of them, in `sha256sum` format
# Nothing here signs or uploads; the workflow does.
set -euo pipefail
umask 022

die() {
  printf 'release-assets: ERROR: %s\n' "$*" >&2
  exit 1
}

[ $# -eq 4 ] || die "usage: release-assets.sh <version> <sha256:digest> <sha256:sandbox digest> <out dir>"
version=$1
digest=$2
sandbox_digest=$3
out=$4
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "\"$version\" is not a version like 1.2.3"
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || die "\"$digest\" is not sha256:<64 hex>"
[[ $sandbox_digest =~ ^sha256:[0-9a-f]{64}$ ]] || die "\"$sandbox_digest\" is not sha256:<64 hex>"
[ ! -e "$out" ] || die "$out exists; give a new folder"

root=$(cd "$(dirname "$0")/../.." && pwd)
installer=$root/deploy/workspace/install.sh
[ -f "$installer" ] || die "run it from a polvo clone"
api=$(sed -n 's/^const API_VERSION = "\([^"]*\)";$/\1/p' "$root/apps/api/src/compose.ts")
# A release is the clone's API_VERSION. A pre-release build (.github/workflows/prerelease.yml),
# X.Y.Z-pre.<commits>.g<commit>, names its commit: it must be this clone's HEAD, so a pre-release
# name is never stamped onto another commit's files.
pre_re='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-pre\.([1-9][0-9]*)\.g([0-9a-f]{12})$'
if [ "$api" != "$version" ]; then
  [[ $version =~ $pre_re ]] || die "version $version is not the clone's API_VERSION ($api), nor a pre-release build of this commit (X.Y.Z-pre.<N>.g<12 hex of HEAD>)"
  head=$(git -C "$root" rev-parse --short=12 HEAD 2>/dev/null) || die "version $version is a pre-release build, and $root is not a git checkout to check its commit against"
  [ "${BASH_REMATCH[5]}" = "$head" ] || die "version $version names commit ${BASH_REMATCH[5]}, but this checkout is at $head"
fi

sha256_of() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

files=$(sed -n 's/^SHIPPED_FILES="\(.*\)"$/\1/p' "$installer")
[ -n "$files" ] || die "SHIPPED_FILES not found in install.sh"
sandcrab_files=$(sed -n 's/^SANDCRAB_FILES="\(.*\)"$/\1/p' "$installer")
[ -n "$sandcrab_files" ] || die "SANDCRAB_FILES not found in install.sh"

# The Sandcrab pin, read (never sourced): each key exactly once, each value in its shape, and the
# archive the x86_64 Linux one of that version (arm64 has no sandboxed path yet).
pin=$root/deploy/sandcrab/sandcrab.pin
[ -f "$pin" ] || die "$pin is missing"
pin_value() {
  local n
  n=$(grep -c "^$1=" "$pin" || true)
  [ "$n" = 1 ] || die "deploy/sandcrab/sandcrab.pin must set $1 exactly once (it does $n times)"
  sed -n "s/^$1=//p" "$pin"
}
sc_version=$(pin_value SANDCRAB_VERSION)
sc_archive=$(pin_value SANDCRAB_ARCHIVE)
sc_sha256=$(pin_value SANDCRAB_SHA256)
[[ $sc_version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] ||
  die "deploy/sandcrab/sandcrab.pin: SANDCRAB_VERSION \"$sc_version\" is not a version like 1.2.3"
[ "$sc_archive" = "sandcrab-$sc_version-x86_64-unknown-linux-gnu.tar.gz" ] ||
  die "deploy/sandcrab/sandcrab.pin: SANDCRAB_ARCHIVE \"$sc_archive\" is not sandcrab-$sc_version-x86_64-unknown-linux-gnu.tar.gz"
[[ $sc_sha256 =~ ^[0-9a-f]{64}$ ]] || die "deploy/sandcrab/sandcrab.pin: SANDCRAB_SHA256 \"$sc_sha256\" is not 64 hex"

# Every source is there before the folder is made, so a failure leaves nothing behind.
for f in $files; do
  [ -f "$root/deploy/workspace/$f" ] || die "deploy/workspace/$f is missing"
done
for entry in $sandcrab_files; do
  [[ $entry =~ ^sandcrab-[a-z.-]+=[A-Za-z0-9/._-]+$ ]] || die "SANDCRAB_FILES entry \"$entry\" is not <asset>=<path>"
  [ -f "$root/deploy/sandcrab/${entry#*=}" ] || die "deploy/sandcrab/${entry#*=} is missing"
done

mkdir -p "$out"
sums=""
assets=""
for f in $files; do
  cp "$root/deploy/workspace/$f" "$out/$f"
  assets="$assets $f"
  [ "$f" = install.sh ] || sums="$sums $(sha256_of "$out/$f"):$f"
done
for entry in $sandcrab_files; do
  f=${entry%%=*}
  cp "$root/deploy/sandcrab/${entry#*=}" "$out/$f"
  assets="$assets $f"
  sums="$sums $(sha256_of "$out/$f"):$f"
done
sums=${sums# }

# Each stamped line exists exactly once in install.sh (DEFAULT_SANDBOX_IMAGE is only checked);
# the stamp is checked again afterwards.
VERSION="$version" DIGEST="$digest" SANDBOX_DIGEST="$sandbox_digest" SUMS="$sums" \
  SC_VERSION="$sc_version" SC_ARCHIVE="$sc_archive" SC_SHA256="$sc_sha256" awk '
  BEGIN {
    v["DEFAULT_VERSION"] = ENVIRON["VERSION"]
    v["DEFAULT_DIGEST"] = ENVIRON["DIGEST"]
    v["RELEASE_SUMS"] = "\"" ENVIRON["SUMS"] "\""
    v["DEFAULT_SANDBOX_DIGEST"] = ENVIRON["SANDBOX_DIGEST"]
    v["SANDCRAB_VERSION"] = ENVIRON["SC_VERSION"]
    v["SANDCRAB_ARCHIVE"] = ENVIRON["SC_ARCHIVE"]
    v["SANDCRAB_SHA256"] = ENVIRON["SC_SHA256"]
  }
  /^[A-Z][A-Z0-9_]*=/ {
    k = substr($0, 1, index($0, "=") - 1)
    if (k == "DEFAULT_SANDBOX_IMAGE") seen[k]++
    if (k in v) { print k "=" v[k]; seen[k]++; next }
  }
  { print }
  END {
    for (k in v) if (seen[k] != 1) exit 1
    if (seen["DEFAULT_SANDBOX_IMAGE"] != 1) exit 1
  }
' "$installer" >"$out/install.sh" ||
  die "install.sh must have each of DEFAULT_VERSION, DEFAULT_DIGEST, RELEASE_SUMS, DEFAULT_SANDBOX_IMAGE, DEFAULT_SANDBOX_DIGEST, SANDCRAB_VERSION, SANDCRAB_ARCHIVE and SANDCRAB_SHA256 exactly once"
for line in "DEFAULT_VERSION=$version" "DEFAULT_DIGEST=$digest" "DEFAULT_SANDBOX_DIGEST=$sandbox_digest" \
  "SANDCRAB_VERSION=$sc_version" "SANDCRAB_ARCHIVE=$sc_archive" "SANDCRAB_SHA256=$sc_sha256"; do
  grep -qx "$line" "$out/install.sh" || die "stamping install.sh failed ($line)"
done
chmod 0755 "$out/install.sh" "$out/polvo" "$out/backup.sh" "$out/restore.sh"

(
  cd "$out"
  for f in $assets; do printf '%s  %s\n' "$(sha256_of "$f")" "$f"; done
) >"$out/SHA256SUMS"
printf 'release-assets: %s for polvo %s (image %s, sandbox image %s, Sandcrab %s)\n' \
  "$out" "$version" "$digest" "$sandbox_digest" "$sc_version"
cat "$out/SHA256SUMS"
