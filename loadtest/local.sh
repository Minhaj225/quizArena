#!/usr/bin/env bash
# The production stack on this computer: two replicas behind Caddy, on http://127.0.0.1:8080.
set -euo pipefail

usage() {
  cat <<'TEXT'
Usage: ./local.sh <command>
  up                 build the server image and start everything, with new secrets
  restart server-1   restart one replica, as in the replica-restart test
  run '<command>'    run a shell command in the folder of the stack, e.g. 'docker compose ps'
  down               stop everything and delete its data
TEXT
  exit 1
}

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
env_file=$here/.env.local
export COMPOSE_PROJECT_NAME=quizarena-loadtest
export COMPOSE_FILE=$here/../infra/docker-compose.prod.yml:$here/docker-compose.local.yml
export COMPOSE_ENV_FILES=$env_file

need_stack() {
  if [[ ! -f $env_file ]]; then
    echo 'The local stack is not up. Start it with ./local.sh up' >&2
    exit 1
  fi
}

case "${1:-}" in
  up)
    docker build --tag quizarena-server:loadtest --build-arg GIT_SHA=loadtest "$here/.."
    umask 077
    cat > "$env_file" <<ENV
ECR_REGISTRY=unused
IMAGE_TAG=unused
API_DOMAIN=:80
ACME_EMAIL=nobody@example.com
NODE_ENV=production
PORT=3000
MONGODB_URI=mongodb://mongo:27017/quizarena
REDIS_URL=redis://redis:6379
REDIS_PASSWORD=$(openssl rand -hex 16)
JWT_ACCESS_SECRET=$(openssl rand -hex 32)
CORS_ORIGIN=http://localhost:5173
COOKIE_SECURE=false
COOKIE_SAMESITE=lax
APP_URL=http://localhost:5173
METRICS_TOKEN=$(openssl rand -hex 16)
LOG_LEVEL=info
TRUST_PROXY=1
RATE_LIMIT_BYPASS_TOKEN=$(openssl rand -hex 16)
ENV
    docker compose up --detach --wait --force-recreate
    curl --fail --silent --show-error --retry 10 --retry-all-errors --retry-delay 1 \
      http://127.0.0.1:8080/ready
    echo ' http://127.0.0.1:8080'
    ;;
  restart)
    [[ ${2:-} =~ ^server-[12]$ ]] || usage
    need_stack
    docker compose restart "$2"
    ;;
  run)
    [[ -n ${2:-} ]] || usage
    need_stack
    exec bash -c "$2"
    ;;
  down)
    need_stack
    docker compose down --volumes
    rm "$env_file"
    ;;
  *) usage ;;
esac
