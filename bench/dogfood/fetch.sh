#!/bin/bash
# What a dogfood session needs on this machine: a Linux Node for the container
# and the container image.
#
#   bench/dogfood/fetch.sh <node-linux-tarball>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [ ! -x "$here/.cache/node/bin/node" ]; then
	mkdir -p "$here/.cache/node"
	tar xzf "${1:?usage: fetch.sh <node-linux-tarball>}" --strip-components=1 -C "$here/.cache/node"
fi
docker build -q -t bottega-dogfood:1 "$here"
