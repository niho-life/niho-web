#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
  printf 'Usage: %s <arm64|x86_64> <output directory>\n' "$0" >&2
  exit 2
fi
node_version=24.23.0
cloudflared_version=2026.11.2
case "$1" in
  arm64)
    node_arch=arm64
    cloudflared_arch=arm64
    node_sha=fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6
    cloudflared_sha=f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55
    ;;
  x86_64)
    node_arch=x64
    cloudflared_arch=amd64
    node_sha=fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666
    cloudflared_sha=6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311
    ;;
  *) printf 'Unsupported architecture: %s\n' "$1" >&2; exit 2 ;;
esac

project=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
mkdir -p "$2"
output=$(CDPATH= cd -- "$2" && pwd)
archive="niho-edit-macos-$1.tar.gz"
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT
payload="$work/niho-edit"
mkdir -p "$payload/bin" "$payload/notices"

download() {
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 180 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | shasum -a 256 -c -
}

node_name="node-v$node_version-darwin-$node_arch"
download "https://nodejs.org/dist/v$node_version/$node_name.tar.gz" "$work/node.tar.gz" "$node_sha"
download "https://github.com/cloudflare/cloudflared/releases/download/$cloudflared_version/cloudflared-darwin-$cloudflared_arch.tgz" "$work/cloudflared.tgz" "$cloudflared_sha"
download "https://raw.githubusercontent.com/cloudflare/cloudflared/$cloudflared_version/LICENSE" "$payload/notices/cloudflared.txt" \
  58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd

tar -xOf "$work/node.tar.gz" "$node_name/bin/node" > "$payload/bin/node"
tar -xOf "$work/node.tar.gz" "$node_name/LICENSE" > "$payload/notices/node.txt"
tar -xOf "$work/cloudflared.tgz" cloudflared > "$payload/bin/cloudflared"
cp "$project/distribution/macos/niho-edit" "$payload/bin/niho-edit"
chmod 755 "$payload/bin/node" "$payload/bin/cloudflared" "$payload/bin/niho-edit"
cp -R "$project/dist" "$project/cli" "$project/distribution/macos/skill" "$payload/"
cp "$project/distribution/macos/install.mjs" "$project/package.json" "$project/package-lock.json" "$payload/"
(cd "$payload" && npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund)

(cd "$payload" && find bin cli dist skill notices -type f -print | LC_ALL=C sort | xargs shasum -a 256 && shasum -a 256 install.mjs package-lock.json) \
  | shasum -a 256 | cut -d ' ' -f 1 > "$payload/bundle-id"
tar -czf "$work/$archive" -C "$work" niho-edit
mv "$work/$archive" "$output/$archive"
(cd "$output" && shasum -a 256 "$archive" > "$archive.sha256")
