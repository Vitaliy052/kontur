#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export work

docker() {
  if [[ " $* " == *' pg_restore '* ]]; then
    [[ " $* " == *' --file=/dev/null '* ]] || return 1
    [[ $(cat) == archive ]]
  else
    printf '%s' "$payload"
    [[ $payload != failed ]]
  fi
}
age() {
  if [[ $3 == empty ]]; then cat >/dev/null; else cat > "$5"; fi
}
rsync() { printf '%s' "${!#}" > "$work/remote"; }
export -f docker age rsync
export payload=archive
old=kontur-20260101T000000Z.dump.age
for mode in local external corrupt failed empty; do
  dir="$work/$mode"
  mkdir "$dir"
  touch -t 202001010000 "$dir/$old" "$dir/other.dump.age"
  case $mode in
    local) bash ops/backup.sh "$dir" test ;;
    external) bash ops/backup.sh "$dir" test example:dir/; [[ $(cat "$work/remote") == example:dir/ ]] ;;
    *)
      [[ $mode == empty ]] || payload=$mode
      if bash ops/backup.sh "$dir" "$mode"; then exit 1; fi
      [[ -f $dir/$old && $(find "$dir" -type f | wc -l) == 2 ]]
      payload=archive
      continue ;;
  esac
  [[ ! -e $dir/$old && -e $dir/other.dump.age && $(cat "$dir"/kontur-*.dump.age) == archive ]]
done
