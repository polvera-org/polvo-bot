#!/bin/sh
# SUDO_ASKPASS helper for running `deploy.sh release` without a terminal (README.md, "Running it
# unattended"). Holds no secret: it prints POLVO_SUDO_PW from the caller's environment, which
# only the same user and root can read. sudo passes a prompt as $1; it is ignored.
printf '%s\n' "${POLVO_SUDO_PW:?POLVO_SUDO_PW is not set}"
