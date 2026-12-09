#!/bin/bash
# Installs agent-browser and its engine for one user, without root or apt (issue #219): the
# fallback for a box whose image does not bake them in. Idempotent: when its own install of this
# pin (on PATH or not), or else the agent-browser on PATH, already runs with its engine's shared
# libraries and a font, it downloads nothing.
#
# Otherwise, into ${POLVO_BROWSER_HOME:-$HOME/.local/share/polvo-browser}:
#   bin/agent-browser          the CLI, unpacked from its pinned npm tarball (never `npm install`ed)
#   chrome-headless-shell/     Chrome for Testing's pinned chrome-headless-shell
#   sysroot/                   only when a shared library or every font is missing: conda-forge
#                              runtime libraries and fonts, installed by a pinned micromamba
# and a wrapper at ${POLVO_BROWSER_BIN_DIR:-$HOME/.local/bin}/agent-browser with the defaults of
# deploy/agent/bin/agent-browser, plus LD_LIBRARY_PATH and FONTCONFIG_FILE for the sysroot.
#
# Every download is checked against deploy/agent/browser.pin; any mismatch stops it before
# anything is installed. Linux (glibc) on x86_64 or arm64. Never runs Playwright.
set -euo pipefail
umask 022

usage() {
  cat <<'EOF'
Usage: install-browser.sh [--pin <path>] [--force]

Installs agent-browser and chrome-headless-shell for this user (no root), pinned by
deploy/agent/browser.pin. Does nothing when its own install of this pin, or the
agent-browser on PATH, already works.

  --pin <path>  the pin file (default: browser.pin next to this script)
  --force       install even when agent-browser already works
  -h, --help    this help

Env: POLVO_BROWSER_HOME (default ~/.local/share/polvo-browser),
     POLVO_BROWSER_BIN_DIR (default ~/.local/bin).
EOF
}

die() {
  printf 'polvo: %s\n' "$1" >&2
  exit 1
}

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
pin=$here/browser.pin
force=0
while (($#)); do
  case $1 in
    --pin)
      [[ $# -ge 2 ]] || die "--pin needs a path"
      pin=$2
      shift 2
      ;;
    --pin=*) pin=${1#--pin=} && shift ;;
    --force) force=1 && shift ;;
    -h | --help) usage && exit 0 ;;
    *)
      printf 'polvo: unknown option %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

# ── The pin ──────────────────────────────────────────────────────────────────────────────────
[[ -f $pin && -r $pin ]] || die "the pin file $pin is missing (default: browser.pin next to this script)"
pin_value() {
  local n
  n=$(grep -c "^$1=" "$pin" || true)
  [[ $n == 1 ]] || die "$pin must set $1 exactly once (it does $n times)"
  sed -n "s/^$1=//p" "$pin"
}
version() {
  local v
  v=$(pin_value "$1")
  [[ $v =~ ^[0-9]+(\.[0-9]+)+(-[0-9A-Za-z.]+)?$ ]] || die "$pin: $1 \"$v\" is not a version like 1.2.3"
  printf '%s' "$v"
}
hash_of() {
  local v
  v=$(pin_value "$1")
  [[ $v =~ ^[0-9a-f]{64}$ ]] || die "$pin: $1 \"$v\" is not a sha256 (64 hex)"
  printf '%s' "$v"
}

[[ $(uname -s) == Linux ]] || die "install-browser.sh runs on Linux only"
case $(uname -m) in
  x86_64 | amd64) arch=AMD64 npm_arch=x64 cft_plat=linux64 mm_plat=linux-64 ;;
  aarch64 | arm64) arch=ARM64 npm_arch=arm64 cft_plat=linux-arm64 mm_plat=linux-aarch64 ;;
  *) die "no agent-browser build for $(uname -m) (x86_64 and arm64 only)" ;;
esac

ab_version=$(version AGENT_BROWSER_VERSION)
ab_sha=$(hash_of "AGENT_BROWSER_SHA256_$arch")
chs_version=$(version CHROME_HEADLESS_SHELL_VERSION)
chs_sha=$(hash_of "CHROME_HEADLESS_SHELL_SHA256_$arch")
mm_version=$(version MICROMAMBA_VERSION)
mm_sha=$(hash_of "MICROMAMBA_SHA256_$arch")

npm_registry=${POLVO_BROWSER_NPM_REGISTRY:-https://registry.npmjs.org}
cft_base=${POLVO_BROWSER_CFT_BASE:-https://storage.googleapis.com/chrome-for-testing-public}
mm_base=${POLVO_BROWSER_MICROMAMBA_BASE:-https://github.com/mamba-org/micromamba-releases/releases/download}
ab_url=$npm_registry/@agent-browser/cli-linux-$npm_arch-gnu/-/cli-linux-$npm_arch-gnu-$ab_version.tgz
chs_url=$cft_base/$chs_version/$cft_plat/chrome-headless-shell-$cft_plat.zip
mm_url=$mm_base/$mm_version/micromamba-$mm_plat

prefix=${POLVO_BROWSER_HOME:-${HOME:?}/.local/share/polvo-browser}
bin_dir=${POLVO_BROWSER_BIN_DIR:-${HOME:?}/.local/bin}
wrapper=$bin_dir/agent-browser
baked_engine=/opt/polvo/agent/libexec/chrome-headless-shell/chrome-headless-shell

# The conda-forge packages for a box without the engine's libraries or any font.
LIBS="nss nspr glib atk-1.0 at-spi2-atk at-spi2-core dbus xorg-libx11 xorg-libxcomposite
  xorg-libxdamage xorg-libxext xorg-libxfixes xorg-libxrandr libgbm libxcb libxkbcommon alsa-lib
  libcups pango cairo"
FONTS="fontconfig font-ttf-dejavu-sans-mono font-ttf-ubuntu font-ttf-source-code-pro"

command -v ldd >/dev/null || die "ldd is missing: cannot check the engine's shared libraries"

# ── Checks ───────────────────────────────────────────────────────────────────────────────────

# missing_libs <engine> [sysroot]: the shared libraries the engine cannot find, one a line.
missing_libs() {
  local out
  if [[ -n ${2:-} ]]; then
    out=$(LD_LIBRARY_PATH="$2/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" ldd "$1" 2>/dev/null || true)
  else
    out=$(ldd "$1" 2>/dev/null || true)
  fi
  printf '%s\n' "$out" | awk '/=> not found/ { print $1 }'
}

# has_fonts [sysroot]: at least one font the engine will see. With a sysroot, its fontconfig is
# the one the wrapper points the engine at.
has_fonts() {
  local sys=${1:-} d
  if [[ -n $sys ]]; then
    [[ -x $sys/bin/fc-list ]] || return 1
    [[ -n $(LD_LIBRARY_PATH="$sys/lib" FONTCONFIG_FILE="$sys/etc/fonts/fonts.conf" "$sys/bin/fc-list" 2>/dev/null | head -n 1) ]]
    return
  fi
  if command -v fc-list >/dev/null; then
    [[ -n $(fc-list 2>/dev/null | head -n 1) ]]
    return
  fi
  # No fontconfig tools: any font file where fontconfig looks by default.
  for d in /usr/share/fonts /usr/local/share/fonts "$HOME/.local/share/fonts" "$HOME/.fonts"; do
    [[ -d $d ]] || continue
    [[ -n $(find "$d" -type f \( -name '*.ttf' -o -name '*.otf' -o -name '*.ttc' \) -print 2>/dev/null | head -n 1) ]] && return 0
  done
  return 1
}

# engine_ok <engine> [sysroot]: the engine is there, finds its libraries and sees a font.
engine_ok() {
  [[ -x $1 ]] || return 1
  [[ -z $(missing_libs "$1" "${2:-}") ]] || return 1
  has_fonts "${2:-}"
}

# ours_working: our own install, stamped with this pin, runs with its engine. Wherever PATH points.
ours_working() {
  local sys=""
  [[ -x $wrapper ]] || return 1
  cmp -s "$pin" "$prefix/browser.pin" || return 1
  "$wrapper" --version >/dev/null 2>&1 || return 1
  [[ -d $prefix/sysroot ]] && sys=$prefix/sysroot
  engine_ok "${AGENT_BROWSER_EXECUTABLE_PATH:-$prefix/chrome-headless-shell/chrome-headless-shell}" "$sys"
}

# working: ours (above), or another agent-browser on PATH (the image's) that runs with its engine.
# Sets working_bin to the one that works.
working_bin=""
working() {
  local found
  if ours_working; then
    working_bin=$wrapper
    return 0
  fi
  found=$(command -v agent-browser) || return 1
  # Ours, and not working: checked above.
  [[ ! $found -ef $wrapper ]] || return 1
  "$found" --version >/dev/null 2>&1 || return 1
  engine_ok "${AGENT_BROWSER_EXECUTABLE_PATH:-$baked_engine}" || return 1
  working_bin=$found
}

# path_note: when ours is not the agent-browser PATH finds, say how to run it.
path_note() {
  local found
  found=$(command -v agent-browser || true)
  if [[ -z $found ]]; then
    printf 'polvo: %s is not on PATH: add it, or run %s by its path.\n' "$bin_dir" "$wrapper" >&2
  elif [[ ! $found -ef $wrapper ]]; then
    printf 'polvo: another agent-browser comes first on PATH (%s): run %s by its path.\n' "$found" "$wrapper" >&2
  fi
}

if [[ $force == 0 ]] && working; then
  printf 'agent-browser is already installed and working (%s). Nothing to do; --force reinstalls.\n' "$working_bin"
  [[ $working_bin != "$wrapper" ]] || path_note
  exit 0
fi

# ── Downloads ────────────────────────────────────────────────────────────────────────────────
# A download slower than 1 KB/s for this many seconds is a stall: curl gives up (and retries).
stall_seconds=${POLVO_BROWSER_STALL_SECONDS:-60}
[[ $stall_seconds =~ ^[1-9][0-9]*$ ]] || die "POLVO_BROWSER_STALL_SECONDS must be a whole number of seconds"

sysroot=$prefix/sysroot
# 1 while a new sysroot is not yet confirmed: a failure before the end removes it, and puts back
# the previous one when sysroot_aside is 1 (it waits in $sysroot.old).
sysroot_pending=0
sysroot_aside=0
cleanup() {
  if [[ $sysroot_pending == 1 ]]; then
    rm -rf "$sysroot"
    [[ $sysroot_aside == 0 ]] || mv "$sysroot.old" "$sysroot"
  fi
  rm -rf "$tmp"
}

mkdir -p "$prefix"
tmp=$(mktemp -d "$prefix/.install.XXXXXX")
trap cleanup EXIT

sha256_of() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
# fetch <what> <url> <sha256> <file>. curl's own messages stay quiet: they can name the proxy.
fetch() {
  local rc=0 got
  printf 'Downloading %s\n' "$1"
  curl -fsL --connect-timeout 30 --speed-limit 1024 --speed-time "$stall_seconds" --retry 2 \
    -o "$4" "$2" 2>/dev/null || rc=$?
  [[ $rc == 0 ]] || die "could not download $1 from $2 (curl exit $rc). Nothing was installed."
  got=$(sha256_of "$4")
  [[ $got == "$3" ]] || die "sha256 mismatch for $1 from $2: expected $3 (browser.pin), got $got. Nothing was installed."
}

fetch "agent-browser $ab_version" "$ab_url" "$ab_sha" "$tmp/agent-browser.tgz"
fetch "chrome-headless-shell $chs_version" "$chs_url" "$chs_sha" "$tmp/chrome-headless-shell.zip"

mkdir "$tmp/npm" "$tmp/cft"
tar -xzf "$tmp/agent-browser.tgz" -C "$tmp/npm" package/bin/agent-browser 2>/dev/null ||
  die "the agent-browser tarball has no package/bin/agent-browser. Nothing was installed."
[[ -f $tmp/npm/package/bin/agent-browser && ! -L $tmp/npm/package/bin/agent-browser ]] ||
  die "package/bin/agent-browser in the tarball is not a file. Nothing was installed."
chmod 0755 "$tmp/npm/package/bin/agent-browser"

if command -v unzip >/dev/null; then
  unzip -q "$tmp/chrome-headless-shell.zip" -d "$tmp/cft" || die "could not unzip chrome-headless-shell. Nothing was installed."
elif command -v python3 >/dev/null; then
  python3 -I -m zipfile -e "$tmp/chrome-headless-shell.zip" "$tmp/cft" ||
    die "could not unzip chrome-headless-shell. Nothing was installed."
else
  die "neither unzip nor python3 is here to unpack chrome-headless-shell. Nothing was installed."
fi
new_engine_dir=$tmp/cft/chrome-headless-shell-$cft_plat
[[ -f $new_engine_dir/chrome-headless-shell ]] ||
  die "the zip has no chrome-headless-shell-$cft_plat/chrome-headless-shell. Nothing was installed."
# python's zipfile drops the modes.
chmod 0755 "$new_engine_dir/chrome-headless-shell"

# ── Libraries and fonts ──────────────────────────────────────────────────────────────────────
missing=$(missing_libs "$new_engine_dir/chrome-headless-shell")
if [[ -n $missing ]] || ! has_fonts; then
  if [[ -d $sysroot ]] && [[ -z $(missing_libs "$new_engine_dir/chrome-headless-shell" "$sysroot") ]] && has_fonts "$sysroot"; then
    printf 'Keeping the libraries and fonts in %s\n' "$sysroot"
  else
    [[ -z $missing ]] || printf 'Missing shared libraries: %s\n' "$(printf '%s' "$missing" | tr '\n' ' ')"
    has_fonts || printf 'No fonts found\n'
    fetch "micromamba $mm_version" "$mm_url" "$mm_sha" "$tmp/micromamba"
    chmod 0755 "$tmp/micromamba"
    printf 'Installing libraries and fonts from conda-forge into %s\n' "$sysroot"
    # The installed wrapper still uses the previous sysroot: set it aside, back on any failure
    # (cleanup). Built in place, not renamed later: a conda prefix names its own path.
    rm -rf "$sysroot.old"
    if [[ -e $sysroot ]]; then
      mv "$sysroot" "$sysroot.old"
      sysroot_aside=1
    fi
    sysroot_pending=1
    # Its log stays out of the output (it can name the proxy); kept, 0600, when it fails.
    # shellcheck disable=SC2086 # LIBS and FONTS are word lists.
    if ! MAMBA_ROOT_PREFIX=$tmp/mamba "$tmp/micromamba" create --yes --quiet --no-rc \
      -p "$sysroot" -c conda-forge --override-channels $LIBS $FONTS >"$tmp/micromamba.log" 2>&1; then
      install -m 0600 "$tmp/micromamba.log" "$prefix/micromamba.log"
      die "micromamba could not install the libraries and fonts (its log: $prefix/micromamba.log). Nothing was installed."
    fi
  fi
  still=$(missing_libs "$new_engine_dir/chrome-headless-shell" "$sysroot")
  [[ -z $still ]] ||
    die "chrome-headless-shell still misses: $(printf '%s' "$still" | tr '\n' ' '). Nothing was installed."
  has_fonts "$sysroot" || die "no fonts in $sysroot after the install. Nothing was installed."
fi

# ── Put in place ─────────────────────────────────────────────────────────────────────────────
mkdir -p "$prefix/bin" "$bin_dir"
mv -f "$tmp/npm/package/bin/agent-browser" "$prefix/bin/agent-browser"
rm -rf "$prefix/chrome-headless-shell.old"
[[ ! -e $prefix/chrome-headless-shell ]] || mv "$prefix/chrome-headless-shell" "$prefix/chrome-headless-shell.old"
mv "$new_engine_dir" "$prefix/chrome-headless-shell"
rm -rf "$prefix/chrome-headless-shell.old"

q_prefix=$(printf '%q' "$prefix")
cat >"$tmp/wrapper" <<EOF
#!/bin/bash
# agent-browser for this user, written by polvo's deploy/agent/install-browser.sh. The defaults of
# /opt/polvo/agent/bin/agent-browser (a value the caller set wins) except --no-sandbox, and the
# libraries and fonts of the install's sysroot when it has one, for this command only. No
# --no-sandbox: this host is not under the workspace's seccomp profile, so Chromium's own sandbox
# can start; inside a container agent-browser adds --no-sandbox by itself.
set -uo pipefail

PREFIX=$q_prefix
EOF
cat >>"$tmp/wrapper" <<'EOF'
REAL=$PREFIX/bin/agent-browser
INSTALL="Install it again: bash deploy/agent/install-browser.sh --force (in a polvo-bot checkout)."

refuse() {
  printf 'polvo: %s\n' "$1" >&2
  exit 1
}

# One socket dir per run (#373): the engine closes the browser in it and removes it when the run
# ends, so a later run never finds this run's page, cookies or storage. Outside a run: per slot.
me=$(id -u)
if [[ -n ${POLVO_RUN_ID:-} ]]; then
  [[ $POLVO_RUN_ID =~ ^[A-Za-z0-9_-]{1,64}$ ]] || refuse "POLVO_RUN_ID is not a run id."
  default_sock=/tmp/ab-$me-$POLVO_RUN_ID
else
  default_sock=/tmp/ab-$me-${POLVO_RUN_SLOT:-0}
fi
export AGENT_BROWSER_EXECUTABLE_PATH="${AGENT_BROWSER_EXECUTABLE_PATH:-$PREFIX/chrome-headless-shell/chrome-headless-shell}"
export AGENT_BROWSER_SOCKET_DIR="${AGENT_BROWSER_SOCKET_DIR:-$default_sock}"
export AGENT_BROWSER_NO_VERSION_CHECK="${AGENT_BROWSER_NO_VERSION_CHECK:-1}"
export AGENT_BROWSER_ARGS="${AGENT_BROWSER_ARGS---disable-dev-shm-usage}"

[[ -x $REAL ]] || refuse "agent-browser is missing ($REAL). $INSTALL"
[[ -x $AGENT_BROWSER_EXECUTABLE_PATH ]] ||
  refuse "the browser engine chrome-headless-shell is missing ($AGENT_BROWSER_EXECUTABLE_PATH). $INSTALL"

sock=$AGENT_BROWSER_SOCKET_DIR
# shellcheck disable=SC2174 # Only the socket dir itself is to be private; its parents (/tmp) are not ours.
mkdir -p -m 0700 "$sock" 2>/dev/null
if [[ $sock == "$default_sock" ]]; then
  # On the shared /tmp, where anyone may have made it first (#400): only a real dir (no symlink) of
  # this uid, mode 0700, else refused and left as it is. `ls -ldn` for the mode and the uid, the same
  # on Linux and macOS: a trailing . or @ (SELinux context, extended attributes) is fine, a + (an
  # ACL) is not.
  read -r mode _ owner _ < <(ls -ldn -- "$sock" 2>/dev/null)
  if [[ -L $sock || ! ${mode:-} =~ ^drwx------[.@]?$ || ${owner:-} != "$me" ]]; then
    refuse "the socket dir $sock is not a private dir of this user. Remove it, or set AGENT_BROWSER_SOCKET_DIR to a short dir of your own."
  fi
fi
[[ -d $sock ]] || refuse "could not make the socket dir $sock. Set AGENT_BROWSER_SOCKET_DIR to a short dir of your own."

if [[ -d $PREFIX/sysroot ]]; then
  LD_LIBRARY_PATH="$PREFIX/sysroot/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
    FONTCONFIG_FILE="$PREFIX/sysroot/etc/fonts/fonts.conf" exec "$REAL" "$@"
fi
exec "$REAL" "$@"
EOF
chmod 0755 "$tmp/wrapper"
mv -f "$tmp/wrapper" "$wrapper"
"$wrapper" --version >/dev/null 2>&1 || die "the installed agent-browser does not run ($wrapper --version failed)"
# The new sysroot is the one in use: the previous one can go.
sysroot_pending=0
rm -rf "$sysroot.old"
# Last: the stamp that says this pin is installed.
cp "$pin" "$prefix/browser.pin"

printf 'Installed agent-browser %s with chrome-headless-shell %s in %s\n' "$ab_version" "$chs_version" "$prefix"
printf 'Command: %s\n' "$wrapper"
path_note
