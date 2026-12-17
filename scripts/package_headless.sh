#!/bin/sh
set -eu
root=$(CDPATH= cd -P -- "$(dirname "$0")/.." && pwd)
exec node "$root/packaging/build-headless.mjs" "$@"
