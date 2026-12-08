#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export HOME="$scratch/home"
export DOCKER_LOG="$scratch/docker.log"
export MAIN_REF="$scratch/main"
export PATH="$scratch/bin:$PATH"
mkdir -p "$HOME" "$scratch/bin"

cat > "$scratch/bin/docker" <<'EOF'
#!/usr/bin/env bash
case " $* " in
  *' pull '*) operation=pull ;;
  *' up '*) operation=up ;;
  *' stop '*) operation=stop ;;
  *) exit 2 ;;
esac
printf '%s %s\n' "$operation" "$CANVAS_IMAGE" >> "$DOCKER_LOG"
[[ "$operation:$CANVAS_IMAGE" != "${FAIL_DOCKER_OPERATION:-}" ]]
EOF
chmod +x "$scratch/bin/docker"
cat > "$scratch/bin/curl" <<'EOF'
#!/usr/bin/env bash
[[ "${!#}" == https://api.github.com/repos/disappear00/OpenHands/commits/main ]] || exit 2
cat "$MAIN_REF"
EOF
chmod +x "$scratch/bin/curl"
ln -s /bin/false "$scratch/bin/git"

image_a="ghcr.io/disappear00/agent-canvas@sha256:$(printf 'a%.0s' {1..64})"
image_b="ghcr.io/disappear00/agent-canvas@sha256:$(printf 'b%.0s' {1..64})"
commit_a=$(printf 'a%.0s' {1..40})
commit_b=$(printf 'b%.0s' {1..40})
compose=$(base64 < "$script_dir/compose.yml" | tr -d '\n\r')
active="$HOME/openhands-canvas/current"
pending="$HOME/openhands-canvas/pending"

printf '%s\n' "$commit_a" > "$MAIN_REF"
FAIL_DOCKER_OPERATION="up:$image_a" bash "$script_dir/deploy.sh" "$image_a" "$compose" "$commit_a" && exit 1
grep -Fx "stop $image_a" "$DOCKER_LOG"
[[ ! -e "$active" ]]
[[ ! -L "$pending" ]]

bash "$script_dir/deploy.sh" "$image_a" "$compose" "$commit_a"
[[ $(cat "$active/image") == "$image_a" ]]
cmp "$active/compose.yml" "$script_dir/compose.yml"

printf '%s\n' "$commit_b" > "$MAIN_REF"
: > "$DOCKER_LOG"
FAIL_DOCKER_OPERATION="pull:$image_b" bash "$script_dir/deploy.sh" "$image_b" "$compose" "$commit_b" && exit 1
[[ $(cat "$DOCKER_LOG") == "pull $image_b" ]]
[[ $(cat "$active/image") == "$image_a" ]]

: > "$DOCKER_LOG"
FAIL_DOCKER_OPERATION="up:$image_b" bash "$script_dir/deploy.sh" "$image_b" "$compose" "$commit_b" && exit 1
grep -Fx "up $image_a" "$DOCKER_LOG"
[[ $(cat "$active/image") == "$image_a" ]]

interrupted="$HOME/openhands-canvas/releases/interrupted"
mkdir "$interrupted"
cp "$script_dir/compose.yml" "$interrupted/compose.yml"
printf '%s\n' "$image_b" > "$interrupted/image"
ln -s "$interrupted" "$pending"
: > "$DOCKER_LOG"
bash "$script_dir/deploy.sh" "$image_a" "$compose" "$commit_a"
[[ $(cat "$DOCKER_LOG") == "up $image_a" ]]
[[ ! -L "$pending" ]]
[[ $(cat "$active/image") == "$image_a" ]]

bash "$script_dir/deploy.sh" "$image_b" "$compose" "$commit_b"
[[ $(cat "$active/image") == "$image_b" ]]
printf 'Deployment tests passed.\n'
