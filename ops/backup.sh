#!/usr/bin/env bash
set -euo pipefail
umask 077

if (( $# < 2 || $# > 3 )); then
  printf 'Использование: bash ops/backup.sh КАТАЛОГ AGE_RECIPIENT [ПОЛЬЗОВАТЕЛЬ@ХОСТ:КАТАЛОГ/]\n' >&2
  exit 2
fi

backup_dir=$1
recipient=$2
offsite=${3-}
mkdir -p -- "$backup_dir"
backup_dir=$(cd -- "$backup_dir" && pwd)
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
compose=(docker compose --env-file "$root/.env" -f "$root/deploy/compose.yaml")
output="$backup_dir/kontur-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
temporary=$(mktemp "$backup_dir/.kontur-XXXXXX")
trap 'rm -f -- "$temporary"' EXIT

# Check the same stream that age encrypts, without persisting plaintext.
# pipefail alone does not propagate failures from process substitution.
verify_dump() {
  tee >("${compose[@]}" exec -T postgres pg_restore --exit-on-error --file=/dev/null)
  wait "$!"
}

"${compose[@]}" exec -T postgres sh -ec \
  'exec pg_dump --no-password -U kontur --format=custom --no-owner --no-privileges -d "$KONTUR_DB_NAME"' |
  verify_dump |
  age --encrypt -r "$recipient" -o "$temporary"
if [[ ! -s $temporary ]]; then
  printf 'Пустой файл резервной копии\n' >&2
  exit 1
fi
ln -T -- "$temporary" "$output"

if [[ -n $offsite ]]; then
  rsync -as -e 'ssh -o BatchMode=yes' -- "$output" "$offsite"
fi
find "$backup_dir" -maxdepth 1 -type f -name 'kontur-????????T??????Z.dump.age' -mmin +8640 -delete

printf '%s\n' "$output"
