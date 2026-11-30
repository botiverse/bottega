#!/bin/bash
# Cache pi's MCP adapter for the offline pi install (offline_agents.install_pi_mcp_adapter). One-time, needs
# network, and a linux x64 machine: the adapter pulls in one native dependency (@napi-rs/keyring), and npm picks
# its binary for the machine it runs on. Uses the cached node (fetch-node.sh), so nothing else is needed.
#
# 7.0.1, not Harbor's pin (2.34.0, for pi <0.86): 7.x supports @earendil-works/pi-ai ^1.0.0, which pi 1.7.0 uses.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
cache="$here/.cache"
version=7.0.1
[ "$(uname -s)-$(uname -m)" = Linux-x86_64 ] || { echo "run this on linux x64 (the bench machine)" >&2; exit 1; }
out="$cache/pi-mcp-adapter-linux-x64.tar.gz"
[ -s "$out" ] && { echo "pi-mcp-adapter: already cached"; exit 0; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
tar -xzf "$cache/node-linux-x64.tar.gz" -C "$work"
node_dir="$(ls -d "$work"/node-*)"
PATH="$node_dir/bin:$PATH" npm install --prefix "$work/adapter" --ignore-scripts --no-fund --no-audit "pi-mcp-adapter@$version"
test -f "$work/adapter/node_modules/pi-mcp-adapter/index.ts"
tar -czf "$out.part" -C "$work/adapter" node_modules package.json && mv "$out.part" "$out"
echo "$version" > "$cache/pi-mcp-adapter-version.txt"
echo "pi-mcp-adapter $version: cached $(du -h "$out" | cut -f1)"
