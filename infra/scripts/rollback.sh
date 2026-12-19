#!/usr/bin/env bash
# Redeploys the tag that was running before the last successful deploy.
set -euo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
cd "$script_dir"
[[ -f .env ]] || cd ..

HISTORY=deploy-history.log

if [[ ! -s $HISTORY ]]; then
  echo "rollback: $PWD/$HISTORY is empty, nothing to roll back to." >&2
  echo "rollback: deploy an explicit tag instead: ./deploy.sh <git-sha>" >&2
  exit 1
fi

# Line format: <ISO date> <old> -> <new>
previous=$(tail -n 1 "$HISTORY" | awk '{print $2}')
if [[ -z $previous ]]; then
  echo "rollback: the last line of $HISTORY has no previous tag." >&2
  exit 1
fi

exec "$script_dir/deploy.sh" "$previous"
