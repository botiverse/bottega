#!/bin/bash
# Cache the comparison agents so they install offline, like bottega does.
#
# Harbor's built-in agents install themselves over the network inside every
# trial's container, which on an emulated amd64 image costs minutes to tens of
# minutes *per trial* and is thrown away when the container is. Fetching the
# same artifacts once, here, turns that into a file upload. See offline_agents.py.
#
# One-time, needs network. Both artifacts are linux-x64, matching the 2.0 images.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
cache="$here/.cache"
mkdir -p "$cache"

# -- claude-code: the released binary, the same one its bootstrap downloads ----
base=https://downloads.claude.ai/claude-code-releases
if [ -s "$cache/claude-linux-x64" ] && [ -s "$cache/claude-version.txt" ]; then
  echo "claude-code: already cached ($(cat "$cache/claude-version.txt"))"
else
  version="$(curl -fsSL "$base/latest")"
  echo "claude-code: downloading $version (linux-x64, ~150 MB)"
  # Into .part first: a truncated binary is worse than a missing one, because it
  # installs fine and fails later as an unreadable error inside a container.
  curl -fL --retry 3 --progress-bar -o "$cache/claude-linux-x64.part" \
    "$base/$version/linux-x64/claude"
  mv "$cache/claude-linux-x64.part" "$cache/claude-linux-x64"
  chmod +x "$cache/claude-linux-x64"
  printf '%s\n' "$version" > "$cache/claude-version.txt"
  echo "claude-code: cached $(du -h "$cache/claude-linux-x64" | cut -f1)"
fi

# -- pi: node with the agent installed into it --------------------------------
# Built inside a linux/amd64 container rather than on the host, so npm resolves
# the platform's packages and not macOS's. The version is hosts/pi's: pi-bottega
# runs that extension on this pi, so a bundle of any other version is rebuilt.
pi_version=1.4.0
if [ -s "$cache/node-pi-linux-x64.tar.gz" ] && [ "$(cat "$cache/pi-version.txt" 2>/dev/null)" = "$pi_version" ]; then
  echo "pi: already cached ($pi_version)"
else
  [ -s "$cache/node-linux-x64.tar.gz" ] || { echo "run fetch-node.sh first" >&2; exit 1; }
  echo "pi: building node+pi bundle in a container"
  docker rm -f pi-offline-build >/dev/null 2>&1 || true
  docker run -d --rm --name pi-offline-build --platform linux/amd64 \
    -v "$cache:/out" debian:12-slim sleep 3600 >/dev/null
  docker exec -e PI_VERSION="$pi_version" pi-offline-build sh -c '
    set -eu
    mkdir -p /opt/node
    tar -xzf /out/node-linux-x64.tar.gz -C /opt/node --strip-components=1
    export PATH=/opt/node/bin:$PATH
    npm install -g "@earendil-works/pi-coding-agent@$PI_VERSION" --no-fund --no-audit >/dev/null
    pi --version
    cd /opt && tar -czf /out/node-pi-linux-x64.tar.gz node
  '
  docker rm -f pi-offline-build >/dev/null 2>&1 || true
  printf '%s\n' "$pi_version" > "$cache/pi-version.txt"
  echo "pi: cached $pi_version, $(du -h "$cache/node-pi-linux-x64.tar.gz" | cut -f1)"
fi
