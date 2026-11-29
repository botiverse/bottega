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
# Built inside a Linux container of the bundle's architecture, not on the host, so npm resolves
# the platform's packages and not macOS's. The version is hosts/pi's: pi-bottega
# runs that extension on this pi, so a bundle of any other version is rebuilt.
pi_version=1.7.0
# Both architectures: the 4.x images are amd64, but some are multi-arch and come up
# native on Apple Silicon, and offline_agents.py picks the bundle by `uname -m`.
for arch in x64 arm64; do
  platform=linux/$([ $arch = x64 ] && echo amd64 || echo arm64)
  stamp="$cache/pi-version-$arch.txt"
  [ $arch = x64 ] && [ ! -e "$stamp" ] && [ -e "$cache/pi-version.txt" ] && cp "$cache/pi-version.txt" "$stamp"
  if [ -s "$cache/node-pi-linux-$arch.tar.gz" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$pi_version" ]; then
    echo "pi ($arch): already cached ($pi_version)"
    continue
  fi
  [ -s "$cache/node-linux-$arch.tar.gz" ] || { echo "run fetch-node.sh first" >&2; exit 1; }
  echo "pi ($arch): building node+pi bundle in a container"
  docker rm -f pi-offline-build-$arch >/dev/null 2>&1 || true
  docker run -d --rm --name pi-offline-build-$arch --platform $platform \
    -v "$cache:/out" debian:12-slim sleep 3600 >/dev/null
  docker exec -e PI_VERSION="$pi_version" -e ARCH=$arch pi-offline-build-$arch sh -c '
    set -eu
    mkdir -p /opt/node
    tar -xzf /out/node-linux-$ARCH.tar.gz -C /opt/node --strip-components=1
    export PATH=/opt/node/bin:$PATH
    npm install -g "@earendil-works/pi-coding-agent@$PI_VERSION" --no-fund --no-audit >/dev/null
    pi --version
    cd /opt && tar -czf /out/node-pi-linux-$ARCH.tar.gz.part node && mv /out/node-pi-linux-$ARCH.tar.gz.part /out/node-pi-linux-$ARCH.tar.gz
  '
  docker rm -f pi-offline-build-$arch >/dev/null 2>&1 || true
  printf '%s\n' "$pi_version" > "$stamp"
  echo "pi ($arch): cached $pi_version, $(du -h "$cache/node-pi-linux-$arch.tar.gz" | cut -f1)"
done
