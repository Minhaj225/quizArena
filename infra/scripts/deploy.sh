#!/usr/bin/env bash
# Rolling deploy of an image tag: one replica at a time. Usage: ./deploy.sh <git-sha>
set -euo pipefail

# On the server this script sits next to .env; in the repo it is one level below (infra/scripts).
cd "$(dirname "${BASH_SOURCE[0]}")"
[[ -f .env ]] || cd ..
# The repo names the file docker-compose.prod.yml; without this, compose would walk up to the
# development docker-compose.yml.
if [[ -z ${COMPOSE_FILE:-} && -f docker-compose.prod.yml ]]; then
  export COMPOSE_FILE=docker-compose.prod.yml
fi

SERVICES=(server-1 server-2)
TIMEOUT_SECONDS=60
HISTORY=deploy-history.log

die() {
  echo "deploy: $*" >&2
  exit 1
}

[[ $# -eq 1 && $1 =~ ^[A-Za-z0-9._-]+$ ]] || die "usage: ./deploy.sh <image-tag>"
new_tag=$1
[[ -f .env ]] || die "no .env found in $PWD"
grep -q '^IMAGE_TAG=' .env || die ".env has no IMAGE_TAG= line"
old_tag=$(grep '^IMAGE_TAG=' .env | cut -d= -f2-)

# A variable in the shell would override the value in .env.
unset IMAGE_TAG

set_tag() {
  sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=$1|" .env
}

wait_healthy() {
  local id status deadline=$((SECONDS + TIMEOUT_SECONDS))
  while ((SECONDS < deadline)); do
    id=$(docker compose ps -q "$1")
    status=$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || true)
    [[ $status == healthy ]] && return 0
    sleep 2
  done
  return 1
}

set_tag "$new_tag"

# Tags are immutable, so an image that is already here never needs to be pulled again.
if ! docker compose pull --policy missing "${SERVICES[@]}"; then
  set_tag "$old_tag"
  die "could not pull $new_tag; nothing was restarted"
fi

for service in "${SERVICES[@]}"; do
  echo "deploy: restarting $service on $new_tag"
  if ! docker compose up -d --no-deps "$service" || ! wait_healthy "$service"; then
    echo "deploy: $service did not become healthy, restoring $old_tag" >&2
    set_tag "$old_tag"
    docker compose up -d --no-deps "${SERVICES[@]}"
    die "deploy of $new_tag failed"
  fi
done

echo "$(date -Is) $old_tag -> $new_tag" >>"$HISTORY"
echo "deploy: $new_tag is live"
