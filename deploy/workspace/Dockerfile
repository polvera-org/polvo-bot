# syntax=docker/dockerfile:1
#
# The workspace image (docs/plans/workspace-container.design.md, sections 3, 4, 5 and 14): the
# one Node process of polvo (API, web app, engine, proxies, pages) plus the tools its harness
# children use. Built from the repository root:
#
#   docker build -f deploy/workspace/Dockerfile -t <name> .
#
# Stages:
#   node     the official Node image for the TARGET platform; only its Node is used
#   build    on the BUILD machine's platform: full install, compile what the API needs
#   prod     on the TARGET platform: the built tree with production dependencies only
#   base     the runtime without the app (Debian 12 slim, Node, tools, users, entrypoint);
#            development mounts the source over /opt/polvo/current (design 7)
#   app      base + the built app; the default target
#
# No secrets in any layer: no .env (the root .dockerignore, an allowlist, keeps them out of the
# context), no token, no login, no secret build argument. No harness CLI either (amendment 1): they are
# installed at run time, as polvo, under /opt/polvo-harness.

ARG NODE_IMAGE=node:26-bookworm-slim
ARG DEBIAN_IMAGE=debian:bookworm-slim
# The sha512 of the pnpm tarball package.json's packageManager names (foundation review RN1):
# `npm view pnpm@<version> dist.integrity`. npm cannot pin a global install by hash itself, so the
# stages below `npm pack` the version, compare its sha512 with this, and install that file. pnpm
# has no dependencies, so the tarball is all of it. A new packageManager version without a new
# value here fails the build, on purpose.
ARG PNPM_INTEGRITY=sha512-yWHR4KLY41TsqlFmuCJRZmi39Ey1vZUSLVkN2Bki9gb1RzttI+xKW+Bef80Y6EiNR9l4u+mBhy8RRdBumnQAFw==

# ── node: the Node runtime for the target platform ────────────────────────────────────────────
# Plus pnpm. Node 26 ships no corepack, so pnpm is installed here, once, as root: the exact version
# package.json's packageManager pins (read from the file, so it cannot drift), checked against
# PNPM_INTEGRITY, into /usr/local/lib/node_modules, which every user can run and no agent can
# write. The build stage repeats the same line. No agent, harness or sandbox slot downloads pnpm at
# run time.
FROM ${NODE_IMAGE} AS node
ARG PNPM_INTEGRITY
COPY package.json /tmp/polvo-package.json
RUN pm=$(node -p 'require("/tmp/polvo-package.json").packageManager.split("+")[0]') \
 && case "$pm" in pnpm@[0-9]*) ;; *) echo "packageManager is not a pinned pnpm: $pm" >&2; exit 1 ;; esac \
 && mkdir /tmp/pnpm-pack && npm pack --silent --pack-destination /tmp/pnpm-pack "$pm" >/dev/null \
 && node -e 'const [f, want] = process.argv.slice(1); \
      const got = "sha512-" + require("crypto").createHash("sha512").update(require("fs").readFileSync(f)).digest("base64"); \
      if (got !== want) { console.error(`${f}: sha512 ${got}, PNPM_INTEGRITY says ${want}. A new packageManager needs its own value (Dockerfile, PNPM_INTEGRITY).`); process.exit(1); }' \
      /tmp/pnpm-pack/*.tgz "$PNPM_INTEGRITY" \
 && npm install -g --no-fund --no-audit /tmp/pnpm-pack/*.tgz \
 && rm -rf /tmp/polvo-package.json /tmp/pnpm-pack /root/.npm \
 && pnpm --version

# ── build: install and compile, on the build machine's own platform ───────────────────────────
# install --frozen-lockfile, then build, limited to what the API serves: @polvo/api with the
# workspace packages it imports, and @polvo/web (its dist is the web app). tsc and vite output is plain JavaScript, so it is the same on every platform.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
ARG PNPM_INTEGRITY
ENV CI=true
COPY package.json /tmp/polvo-package.json
RUN pm=$(node -p 'require("/tmp/polvo-package.json").packageManager.split("+")[0]') \
 && case "$pm" in pnpm@[0-9]*) ;; *) echo "packageManager is not a pinned pnpm: $pm" >&2; exit 1 ;; esac \
 && mkdir /tmp/pnpm-pack && npm pack --silent --pack-destination /tmp/pnpm-pack "$pm" >/dev/null \
 && node -e 'const [f, want] = process.argv.slice(1); \
      const got = "sha512-" + require("crypto").createHash("sha512").update(require("fs").readFileSync(f)).digest("base64"); \
      if (got !== want) { console.error(`${f}: sha512 ${got}, PNPM_INTEGRITY says ${want}. A new packageManager needs its own value (Dockerfile, PNPM_INTEGRITY).`); process.exit(1); }' \
      /tmp/pnpm-pack/*.tgz "$PNPM_INTEGRITY" \
 && npm install -g --no-fund --no-audit /tmp/pnpm-pack/*.tgz \
 && rm -rf /tmp/polvo-package.json /tmp/pnpm-pack /root/.npm
WORKDIR /src
COPY . .
# The web app's build id (version.json): the context has no .git, so pass the commit.
ARG POLVO_BUILD=
RUN pnpm install --frozen-lockfile </dev/null
RUN VITE_POLVO_BUILD="$POLVO_BUILD" pnpm turbo run build --filter=@polvo/api... --filter=@polvo/web </dev/null \
 && test -f apps/api/dist/main.js && test -f apps/api/dist/ops/cli.js && test -f apps/web/dist/index.html
# The tree without any node_modules: the prod stage installs those for the target platform.
RUN mkdir /out && tar -C /src --exclude=node_modules --exclude=.turbo -cf - . | tar -C /out -xf -

# ── prod: production dependencies, on the TARGET platform ─────────────────────────────────────
# Platform-specific packages are installed here, not copied from build: @polvo/site-kit depends
# on vite, which pulls esbuild and rollup binaries per platform, and agents run vite through
# `polvo-site`. A cross-platform build therefore emulates this one stage.
#
# The page toolchain for runs in a Sandcrab sandbox (issue #84), in /opt/polvo/site-kit: `kit/`,
# @polvo/site-kit with its production dependencies (@polvo/ui and @polvo/character copied in,
# react, vite and theirs) as `pnpm deploy` lays it out, whose links all stay inside it; and
# `build-id`, a hash of that tree. A sandbox has the `base` stage only, not the app, so with
# POLVO_ISOLATION=sandcrab the API copies `kit/` to <harness root>/polvo-site/<build id>/ at start
# (apps/api/src/compose/site-kit-export.ts). Made before the app's install, which it does not
# touch; a link that leaves the tree, or a kit that cannot scaffold and build a page, fails here.
FROM node AS prod
ENV CI=true
COPY --from=build /out /opt/polvo/current
WORKDIR /opt/polvo/current
# The `rm`: pnpm deploy links the package back to its own source in .pnpm/node_modules; nothing in
# the kit imports it, and that link leaves kit/.
RUN pnpm --filter @polvo/site-kit deploy --legacy --prod --config.store-dir=/tmp/pnpm-store /opt/polvo/site-kit/kit </dev/null \
 && rm -f /opt/polvo/site-kit/kit/node_modules/.pnpm/node_modules/@polvo/site-kit \
 && bad=$(find /opt/polvo/site-kit/kit -type l -exec sh -c 'for l; do case "$(realpath -m "$l")" in /opt/polvo/site-kit/kit/*) ;; *) echo "$l";; esac; done' sh {} +) \
 && if [ -n "$bad" ]; then echo "links that leave /opt/polvo/site-kit/kit: $bad" >&2; exit 1; fi \
 && chmod -R a+rX,go-w /opt/polvo/site-kit \
 && smoke=$(mktemp -d) && cd "$smoke" \
 && node /opt/polvo/site-kit/kit/bin/polvo-site.mjs new >/dev/null \
 && node /opt/polvo/site-kit/kit/bin/polvo-site.mjs build >/dev/null \
 && test -f .polvo/out/site/index.html \
 && cd /opt/polvo/current && rm -rf "$smoke" \
 && (cd /opt/polvo/site-kit/kit && tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - .) \
      | sha256sum | cut -c1-16 > /opt/polvo/site-kit/build-id \
 && chmod 0644 /opt/polvo/site-kit/build-id
RUN pnpm install --prod --frozen-lockfile --filter "@polvo/api..." --config.store-dir=/tmp/pnpm-store </dev/null \
 && rm -rf /tmp/pnpm-store /root/.cache \
 && chmod -R a+rX,go-w /opt/polvo/current

# ── base: the runtime without the app ─────────────────────────────────────────────────────────
FROM ${DEBIAN_IMAGE} AS base

# One line per package, why it is here (spike S6 measured the sizes):
#   ca-certificates  TLS for git, curl and the harness CLIs
#   curl             the health check; harness installs download with it (S6)
#   jq               harness installs read the Claude manifest with it (S6)
#   gpgv             verifies the signed Claude manifest (S6); no full gnupg needed
#   util-linux       /usr/bin/setpriv (privilege drop) and /usr/bin/prlimit (sandbox slots)
#   nftables         the entrypoint loads the per-uid egress table (polvo.nft)
#   iproute2         /bin/ip: a sandbox step brings up the loopback of its own network namespace
#   git              repos and checkouts; bookworm has 2.39, the API needs 2.38 or newer (S2)
#   openssh-client   git over ssh
#   ripgrep          agents call rg from the shell (the CLIs carry their own)
#   python3          agents run scripts and build tools that need it
#   build-essential  agents build native packages (design 4.1; first to go if size matters, 4.3)
#   xz-utils unzip zip  archives agents and package managers unpack
#   less procps file    everyday shell tools agents expect (ps, file, a pager for git)
#   libglib2.0-0 libnss3 libnspr4 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0
#   libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libxkbcommon0
#   libgbm1 libdrm2 libexpat1 libudev1 libasound2
#                    what chrome-headless-shell (the agents' browser engine, below) links: native
#                    amd64 and arm64, ~30 MB with their dependencies, found by the system ld.so
#                    without LD_LIBRARY_PATH; the ldd check below fails the build if one is missing
#   fontconfig fonts-dejavu-core  fonts for its screenshots (without a font no text is drawn);
#                    /etc/fonts/fonts.conf finds them without FONTCONFIG_FILE
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl jq gpgv util-linux nftables iproute2 git openssh-client ripgrep \
      python3 build-essential xz-utils unzip zip less procps file \
      libglib2.0-0 libnss3 libnspr4 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 \
      libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libxkbcommon0 \
      libgbm1 libdrm2 libexpat1 libudev1 libasound2 fontconfig fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

# Node from the official image of the same Debian release (glibc matches): the binary, npm and
# the pinned pnpm the node stage installed (root-owned, 0755: agents run it, never replace it).
# Node 26 has no corepack. The sandbox gives pnpm `manage-package-manager-versions=false`, so by
# default a repo that pins another pnpm runs this one rather than fetching its own. It is a default
# the repo's pnpm-workspace.yaml can turn off; the wall is the slot uid and the egress filter
# (engine sandbox/slot.ts).
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && ln -s ../lib/node_modules/pnpm/bin/pnpm.cjs /usr/local/bin/pnpm \
 && ln -s ../lib/node_modules/pnpm/bin/pnpx.cjs /usr/local/bin/pnpx \
 && node --version && pnpm --version && git --version

# Users (design 5.3). polvo is baked at POLVO_UID/POLVO_GID; data mounted in place from an older
# install passes its own numbers at run time and the entrypoint rewrites that one line (so data on
# disk keeps matching). The pool users are baked for fixed ranges, each with a group of the same
# number (no login, no home, locked password); polvo is in every agent group and in no
# untrusted group. POLVO_AGENT_POOL and POLVO_UNTRUSTED_POOL must lie inside these ranges.
ARG POLVO_UID=60999
ARG POLVO_GID=60999
ARG AGENT_UIDS=61000-61255
ARG UNTRUSTED_UIDS=62000-62063
# The harness installer's `--version` check (review M3): a uid of its own, outside both ranges, so
# no space ever holds it; polvo.nft refuses it every packet. No group polvo is in.
ARG CHECK_UID=60998
# "Log in with your Claude account" runs `claude setup-token` as this uid: outside both ranges, no
# group polvo is in, and polvo.nft lets it reach the egress proxy only (login_out).
ARG LOGIN_UID=60997
RUN set -eu; \
    for u in "$CHECK_UID" "$LOGIN_UID"; do \
      for r in "$AGENT_UIDS" "$UNTRUSTED_UIDS"; do \
        if [ "$u" -ge "${r%-*}" ] && [ "$u" -le "${r#*-}" ]; then echo "uid $u lies in $r" >&2; exit 1; fi; \
      done; \
      [ "$u" != "$POLVO_UID" ] || { echo "uid $u is POLVO_UID" >&2; exit 1; }; \
    done; \
    [ "$CHECK_UID" != "$LOGIN_UID" ] || { echo "LOGIN_UID is CHECK_UID" >&2; exit 1; }; \
    groupadd --gid "$POLVO_GID" polvo; \
    useradd --no-log-init --uid "$POLVO_UID" --gid polvo --no-create-home --home-dir /var/lib/polvo \
      --shell /usr/sbin/nologin --comment "polvo-bot service" polvo; \
    groups=""; \
    for uid in $(seq "${AGENT_UIDS%-*}" "${AGENT_UIDS#*-}"); do \
      groupadd --gid "$uid" "polvo-agent-$uid"; \
      useradd --no-log-init --uid "$uid" --gid "$uid" --no-create-home --home-dir /nonexistent \
        --shell /usr/sbin/nologin --comment "polvo harness user" "polvo-agent-$uid"; \
      groups="$groups${groups:+,}polvo-agent-$uid"; \
    done; \
    usermod --append --groups "$groups" polvo; \
    for uid in $(seq "${UNTRUSTED_UIDS%-*}" "${UNTRUSTED_UIDS#*-}"); do \
      groupadd --gid "$uid" "polvo-untrusted-$uid"; \
      useradd --no-log-init --uid "$uid" --gid "$uid" --no-create-home --home-dir /nonexistent \
        --shell /usr/sbin/nologin --comment "polvo sandbox slot" "polvo-untrusted-$uid"; \
    done; \
    groupadd --gid "$CHECK_UID" polvo-harness-check; \
    useradd --no-log-init --uid "$CHECK_UID" --gid "$CHECK_UID" --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin --comment "polvo harness version check" polvo-harness-check; \
    groupadd --gid "$LOGIN_UID" polvo-harness-login; \
    useradd --no-log-init --uid "$LOGIN_UID" --gid "$LOGIN_UID" --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin --comment "polvo harness sign-in" polvo-harness-login; \
    # The harness CLIs' install root (amendment 1): written by polvo only, read by the pool.
    install -d -o polvo -g polvo -m 0755 /opt/polvo-harness; \
    install -d -o root -g root -m 0755 /opt/polvo/workspace; \
    printf 'IMAGE_POLVO_UID=%s\nIMAGE_POLVO_GID=%s\nIMAGE_AGENT_UIDS=%s\nIMAGE_UNTRUSTED_UIDS=%s\nIMAGE_CHECK_UID=%s\nIMAGE_LOGIN_UID=%s\n' \
      "$POLVO_UID" "$POLVO_GID" "$AGENT_UIDS" "$UNTRUSTED_UIDS" "$CHECK_UID" "$LOGIN_UID" >/opt/polvo/workspace/image.env

# The agent's computer (docs/plans/agent-computer.design.md 4.2, 6): /opt/polvo/agent, root-owned,
# read and execute only for every run user. The real gh goes to libexec (the shim in bin, first on
# a computer run's PATH, execs it with a lent token); pinned by version and the sha256 of each
# architecture's tarball, from the release's gh_<version>_checksums.txt. A new GH_VERSION without
# new sums fails the build, on purpose.
ARG GH_VERSION=2.105.0
ARG GH_SHA256_AMD64=79e7ab5db738c48777b696e374f8b428f0647debfb424f44d2f426370407fe2f
ARG GH_SHA256_ARM64=b1278c75107423d818f1937fd92cafc9e5e9b606631568f68d7fb816f5885a02
RUN set -eu; \
    arch=$(dpkg --print-architecture); \
    case "$arch" in \
      amd64) sum=$GH_SHA256_AMD64 ;; \
      arm64) sum=$GH_SHA256_ARM64 ;; \
      *) echo "no gh checksum for $arch" >&2; exit 1 ;; \
    esac; \
    tgz=/tmp/gh.tar.gz; \
    curl -fsSL --proto '=https' -o "$tgz" \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${arch}.tar.gz"; \
    echo "$sum  $tgz" | sha256sum -c -; \
    install -d -o root -g root -m 0755 /opt/polvo/agent /opt/polvo/agent/bin /opt/polvo/agent/libexec /opt/polvo/agent/hooks; \
    tar -xzf "$tgz" -C /tmp "gh_${GH_VERSION}_linux_${arch}/bin/gh"; \
    install -o root -g root -m 0755 "/tmp/gh_${GH_VERSION}_linux_${arch}/bin/gh" /opt/polvo/agent/libexec/gh; \
    rm -rf "$tgz" "/tmp/gh_${GH_VERSION}_linux_${arch}"; \
    /opt/polvo/agent/libexec/gh --version
COPY --chmod=0755 deploy/agent/bin/gh /opt/polvo/agent/bin/gh
COPY --chmod=0755 deploy/agent/libexec/git-credential-polvo /opt/polvo/agent/libexec/git-credential-polvo
COPY --chmod=0644 deploy/agent/libexec/gh-forward.mjs /opt/polvo/agent/libexec/gh-forward.mjs
COPY --chmod=0755 deploy/agent/hooks/pre-push /opt/polvo/agent/hooks/pre-push
COPY --chmod=0644 deploy/agent/README.md /opt/polvo/agent/README.md

# The browser agents take screenshots with (issue #219), root-owned like gh: the agent-browser CLI
# at libexec/agent-browser and Chrome for Testing's chrome-headless-shell, its engine, in
# libexec/chrome-headless-shell/. Versions and the sha256 of each architecture's download come
# from deploy/agent/browser.pin, which deploy/agent/install-browser.sh reads too; bind-mounted, not
# copied, as the image does not need it. A new version without new sums fails the build, on purpose.
# No AGENT_BROWSER_* in ENV: a harness child's env is built from scratch, and the shim below
# (bin/agent-browser) sets the defaults itself.
RUN --mount=type=bind,source=deploy/agent/browser.pin,target=/tmp/browser.pin \
    set -eu; \
    pin() { v=$(sed -n "s/^$1=//p" /tmp/browser.pin); [ -n "$v" ] || { echo "browser.pin has no $1" >&2; exit 1; }; echo "$v"; }; \
    arch=$(dpkg --print-architecture); \
    case "$arch" in \
      amd64) npm_arch=x64; cft=linux64; sum_of=AMD64 ;; \
      arm64) npm_arch=arm64; cft=linux-arm64; sum_of=ARM64 ;; \
      *) echo "no agent-browser pin for $arch" >&2; exit 1 ;; \
    esac; \
    ab_version=$(pin AGENT_BROWSER_VERSION); ab_sum=$(pin "AGENT_BROWSER_SHA256_$sum_of"); \
    chs_version=$(pin CHROME_HEADLESS_SHELL_VERSION); chs_sum=$(pin "CHROME_HEADLESS_SHELL_SHA256_$sum_of"); \
    tmp=$(mktemp -d); \
    curl -fsSL --proto '=https' -o "$tmp/agent-browser.tgz" \
      "https://registry.npmjs.org/@agent-browser/cli-linux-${npm_arch}-gnu/-/cli-linux-${npm_arch}-gnu-${ab_version}.tgz"; \
    echo "$ab_sum  $tmp/agent-browser.tgz" | sha256sum -c -; \
    curl -fsSL --proto '=https' -o "$tmp/chrome-headless-shell.zip" \
      "https://storage.googleapis.com/chrome-for-testing-public/${chs_version}/${cft}/chrome-headless-shell-${cft}.zip"; \
    echo "$chs_sum  $tmp/chrome-headless-shell.zip" | sha256sum -c -; \
    tar -xzf "$tmp/agent-browser.tgz" -C "$tmp" package/bin/agent-browser; \
    install -o root -g root -m 0755 "$tmp/package/bin/agent-browser" /opt/polvo/agent/libexec/agent-browser; \
    unzip -q "$tmp/chrome-headless-shell.zip" -d "$tmp"; \
    mv "$tmp/chrome-headless-shell-$cft" /opt/polvo/agent/libexec/chrome-headless-shell; \
    chown -R root:root /opt/polvo/agent/libexec/chrome-headless-shell; \
    chmod -R a+rX,go-w /opt/polvo/agent/libexec/chrome-headless-shell; \
    test -x /opt/polvo/agent/libexec/chrome-headless-shell/chrome-headless-shell; \
    rm -rf "$tmp"
COPY --chmod=0755 deploy/agent/bin/agent-browser /opt/polvo/agent/bin/agent-browser
# Standard and QA runs have /usr/local/bin on PATH, computer runs /opt/polvo/agent/bin first: one
# link, one home. Then the smoke check, as the page kit's in `prod`: no library of the engine
# missing, at least one font, and agent-browser, as the first pool user, screenshots a page to a
# PNG under the build's own seccomp profile (Docker's default, which refuses Chromium's sandbox as
# deploy/workspace/seccomp.json does: the shim's --no-sandbox is what lets it start).
RUN set -eu; \
    ln -s /opt/polvo/agent/bin/agent-browser /usr/local/bin/agent-browser; \
    libs=$(ldd /opt/polvo/agent/libexec/chrome-headless-shell/chrome-headless-shell); \
    missing=$(echo "$libs" | grep 'not found' || true); \
    if [ -n "$missing" ]; then echo "chrome-headless-shell needs what the image lacks:" >&2; echo "$missing" >&2; exit 1; fi; \
    [ "$(fc-list | wc -l)" -gt 0 ] || { echo "no font: fc-list lists none" >&2; exit 1; }; \
    /opt/polvo/agent/bin/agent-browser --version; \
    u=${AGENT_UIDS%-*}; smoke=$(mktemp -d); chown "$u:$u" "$smoke"; \
    ab() { setpriv --reuid="$u" --regid="$u" --clear-groups -- \
      env -i HOME="$smoke" TMPDIR="$smoke" PATH=/usr/local/bin:/usr/bin:/bin agent-browser "$@"; }; \
    ab open 'data:text/html,<h1>ok</h1>'; \
    ab screenshot "$smoke/ok.png"; \
    ab close; \
    [ "$(head -c 8 "$smoke/ok.png" | od -An -tx1 | tr -d ' \n')" = 89504e470d0a1a0a ] \
      || { echo "agent-browser wrote no PNG" >&2; exit 1; }; \
    rm -rf "$smoke" "/tmp/ab-$u-"* /tmp/ab-0-0

# The firewall template; the entrypoint renders it.
COPY --chmod=0644 deploy/workspace/polvo.nft /opt/polvo/workspace/polvo.nft
COPY --chmod=0755 deploy/workspace/entrypoint.sh /opt/polvo/workspace/entrypoint.sh

ENV NODE_ENV=production \
    PATH=/usr/local/bin:/usr/bin:/bin \
    POLVO_DATA_DIR=/var/lib/polvo \
    POLVO_WEB_DIST=/opt/polvo/current/apps/web/dist
WORKDIR /opt/polvo/current/apps/api
EXPOSE 4420 4430 4440

# Runs as root on purpose: the entrypoint loads nftables (NET_ADMIN), then drops to polvo with
# five capabilities before anything of the app runs. There is no USER line for that reason.
ENTRYPOINT ["/opt/polvo/workspace/entrypoint.sh"]
CMD ["serve"]

# ── app: the runtime with the built app ───────────────────────────────────────────────────────
FROM base AS app
ARG POLVO_BUILD=
# The version this image was built as: a release's equals API_VERSION, a pre-release's is
# X.Y.Z-pre.<N>.g<commit> (.github/workflows/image-build.yml passes both). The API reports it
# (/health, /api/about) and POLVO_BUILD as the build; empty means API_VERSION and no build.
ARG POLVO_IMAGE_VERSION=
ENV POLVO_IMAGE_VERSION=$POLVO_IMAGE_VERSION \
    POLVO_BUILD=$POLVO_BUILD
LABEL org.opencontainers.image.title="polvo" \
      org.opencontainers.image.description="Polvo workspace: the API, web app and agent harness host" \
      org.opencontainers.image.source="https://github.com/polvera-org/polvo-bot" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.revision="${POLVO_BUILD}"
COPY --from=prod /opt/polvo/current /opt/polvo/current
COPY --from=prod /opt/polvo/site-kit /opt/polvo/site-kit
# /health answers 200 with the database up, 503 without; migrations run before the port opens.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsS --max-time 4 -o /dev/null "http://127.0.0.1:${POLVO_PORT:-4420}/health" || exit 1
