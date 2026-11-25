#!/usr/bin/env bash
set -euo pipefail
umask 077

if (( $# != 3 )) || [[ ! $3 =~ ^kontur_restore_[a-z0-9_]{1,48}$ ]]; then
  printf 'Использование: bash ops/restore.sh ФАЙЛ.dump.age AGE_IDENTITY kontur_restore_ИМЯ\n' >&2
  exit 2
fi

archive=$1
identity=$2
target=$3
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
compose=(docker compose --env-file "$root/.env" -f "$root/deploy/compose.yaml")
temporary=$(mktemp -d)
trap 'rm -f -- "$temporary/kontur.dump"; rmdir -- "$temporary"' EXIT
dump="$temporary/kontur.dump"

age --decrypt -i "$identity" -o "$dump" -- "$archive"
"${compose[@]}" exec -T postgres pg_restore --list < "$dump" > /dev/null
"${compose[@]}" exec -T postgres createdb --no-password -U postgres --owner=kontur "$target"
"${compose[@]}" exec -T postgres pg_restore --no-password -U postgres --role=kontur \
  --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$target" < "$dump"
printf 'Копия восстановлена в базу %s\n' "$target"
