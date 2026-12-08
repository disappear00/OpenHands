#!/usr/bin/env bash
set -euo pipefail

image=${1:?Expected the published image digest}
compose_base64=${2:?Expected the encoded Compose file}
commit=${3:?Expected the commit SHA}
if [[ ! "$image" =~ ^ghcr\.io/disappear00/agent-canvas@sha256:[0-9a-f]{64}$ ]]; then
  printf 'Unexpected image reference: %s\n' "$image" >&2
  exit 1
fi
if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  printf 'Invalid commit SHA.\n' >&2
  exit 1
fi

umask 077
deploy_dir="$HOME/openhands-canvas"
mkdir -p "$deploy_dir/releases"
exec 9>"$deploy_dir/deploy.lock"
flock -w 10800 9
current="$deploy_dir/current"
pending="$deploy_dir/pending"

compose() {
  local release_dir=$1
  shift
  CANVAS_IMAGE=$(cat "$release_dir/image") docker compose \
    --project-name openhands-canvas --file "$release_dir/compose.yml" "$@"
}

restore_deployment() {
  if [[ -L "$current" ]]; then
    compose "$current" up -d --wait --wait-timeout 150 --pull never || return 1
    printf 'Restored the previous deployment.\n' >&2
  else
    compose "$pending" stop canvas || return 1
  fi
  rm -- "$pending"
}

finish_deployment() {
  local status=$?
  if [[ -L "$pending" ]]; then
    printf 'Deployment failed for %s.\n' "$image" >&2
    restore_deployment || printf 'Recovery failed; pending deployment kept.\n' >&2
  fi
  exit "$status"
}

require_current_main() {
  local main_sha
  main_sha=$(curl --fail --silent --show-error --connect-timeout 8 --max-time 15 \
    --retry 2 --header 'Accept: application/vnd.github.sha' \
    https://api.github.com/repos/disappear00/OpenHands/commits/main)
  if [[ ! "$main_sha" =~ ^[0-9a-f]{40}$ ]]; then
    printf 'GitHub did not return a valid main commit SHA.\n' >&2
    exit 1
  fi
  if [[ "$main_sha" != "$commit" ]]; then
    printf 'Skipping deployment of %s because main has advanced.\n' "$commit"
    exit 0
  fi
}

if [[ -L "$pending" ]]; then
  printf 'Recovering an interrupted deployment.\n' >&2
  restore_deployment
fi
require_current_main

candidate=$(mktemp -d "$deploy_dir/releases/release.XXXXXXXX")
printf '%s' "$compose_base64" | base64 --decode > "$candidate/compose.yml"
printf '%s\n' "$image" > "$candidate/image"
compose "$candidate" pull canvas
require_current_main

trap finish_deployment EXIT
trap 'exit 1' HUP INT TERM
ln -s "$candidate" "$pending"
compose "$candidate" up -d --wait --wait-timeout 150 --pull never
mv -Tf "$pending" "$current"
printf 'Deployed %s\n' "$image"
