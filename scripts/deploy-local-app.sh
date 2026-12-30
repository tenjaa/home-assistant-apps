#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: bash scripts/deploy-local-app.sh /path/to/local_apps" >&2
  exit 1
fi

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
source_dir="$(cd "$script_dir/../tiny-trmnl" && pwd -P)"
local_apps="$(cd "$1" && pwd -P)"
destination="$local_apps/tiny-trmnl-dev"
marker="$destination/.tiny-trmnl-local-deployment"
node_version="${NODE_VERSION:-26.15.1}"

if [[ ! "$node_version" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
  echo "NODE_VERSION must be a numeric Node.js version, e.g. 26.15.1." >&2
  exit 1
fi
if [ -L "$destination" ]; then
  echo "Refusing to deploy to a symlink: $destination" >&2
  exit 1
fi
case "$destination/" in
  "$source_dir/"*) echo "The destination cannot be inside the source directory." >&2; exit 1 ;;
esac
if [ -e "$destination" ]; then
  if [ ! -f "$marker" ] || [ -L "$marker" ]; then
    echo "Refusing to overwrite an unmanaged directory: $destination" >&2
    exit 1
  fi
else
  mkdir "$destination"
  : > "$marker"
fi

rsync -r --delete \
  --exclude '/.tiny-trmnl-local-deployment' \
  --exclude '/.idea/' \
  --exclude '/node_modules/' \
  --exclude '/playwright-report/' \
  --exclude '/test-results/' \
  --exclude '/tmp/' \
  "$source_dir/" "$destination/"

if ! grep -q '^ARG NODE_VERSION$' "$destination/Dockerfile"; then
  echo "Could not find ARG NODE_VERSION in the copied Dockerfile." >&2
  exit 1
fi
if ! grep -q '^name:' "$destination/config.yaml"; then
  echo "Could not find name in the copied config.yaml." >&2
  exit 1
fi
sed -e '/^image:/d' -e 's/^name:.*/name: "tiny-TRMNL (Local Test)"/' \
  "$destination/config.yaml" > "$destination/config.yaml.local"
mv "$destination/config.yaml.local" "$destination/config.yaml"
sed "s/^ARG NODE_VERSION$/ARG NODE_VERSION=$node_version/" \
  "$destination/Dockerfile" > "$destination/Dockerfile.local"
mv "$destination/Dockerfile.local" "$destination/Dockerfile"

echo "Copied local app to $destination."
echo "In Home Assistant, check for app updates, then install or rebuild the local tiny-TRMNL app."
