#!/usr/bin/env bash
set -euo pipefail

data_dir=$(mktemp -d)
container_id=
cleanup() {
  if [[ -n "$container_id" ]]; then
    docker rm -f "$container_id" >/dev/null
  fi
  rm -f "$data_dir/options.json" "$data_dir/screens.json"
  rmdir "$data_dir"
}
trap cleanup EXIT

printf '%s\n' '{"baseUrl":"http://localhost:8080","ha":{"baseUrl":"http://localhost:8123","token":""}}' > "$data_dir/options.json"
printf '%s\n' '[]' > "$data_dir/screens.json"

container_id=$(docker run -d -p 127.0.0.1::8080 \
  --mount "type=bind,src=$data_dir,dst=/data" "$1")

for _ in {1..30}; do
  port=$(docker port "$container_id" 8080/tcp 2>/dev/null | cut -d: -f2 || true)
  if [[ -n "$port" ]] && curl -fsS --max-time 2 "http://127.0.0.1:$port/api/config/screens" 2>/dev/null \
    | jq -e '.screenConfigs == []' >/dev/null; then
    exit 0
  fi
  if [[ "$(docker inspect -f '{{.State.Running}}' "$container_id")" != "true" ]]; then
    break
  fi
  sleep 1
done

docker logs "$container_id"
echo "Container failed to start and serve the screen configuration" >&2
exit 1
