#!/bin/sh
# Practises a recovery on the local containers: backs up a database, by default the development one, restores the file into a new empty
# database, compares the two and removes the copy. In the original it only notes that a backup was made.
# Stop the worker first if it is running, or the original may change before the two are compared.
#   sh infrastructure/scripts/restore-exercise.sh [database]
set -eu
cd "$(dirname "$0")/../.."
# Git Bash on Windows would rewrite the paths inside the container.
export MSYS_NO_PATHCONV=1
in_db() { docker compose exec -T -e PGUSER=kramik -e PGPASSWORD=kramik_local_only "$@"; }
url=postgresql://kramik:kramik_local_only@127.0.0.1:5432
from=${1:-kramik_dev}
copy=kramik_restore_$(date +%s)
work=/tmp/kramik-exercise-$(date +%s)
key=$work/key
# Also after a failure, nothing stays behind.
clean_up() {
  code=$?
  trap - EXIT
  for d in "$copy" "${copy}_2"; do in_db db dropdb --if-exists "$d" < /dev/null 2> /dev/null || code=1; done
  in_db db sh -c "rm -r $work" < /dev/null || code=1
  rm -f "/tmp/$from.txt" "/tmp/$copy.txt"
  [ "$code" != 0 ] || echo 'Done. The copy, the file and its key were removed.'
  exit "$code"
}
trap clean_up EXIT
# A key for this exercise only. A real one comes from a secret store and is also kept somewhere else.
in_db db sh -c "umask 077; mkdir $work; head -c 32 /dev/urandom | base64 > $key"
echo '1. Back up'
started=$(date +%s)
file=$(in_db -e DATABASE_URL=$url/$from -e BACKUP_KEY_FILE=$key -e BACKUP_DIR=$work db sh -s \
  < infrastructure/scripts/backup.sh)
echo "   $file"
echo '2. Restore into an empty database'
in_db db createdb "$copy"
in_db -e RESTORE_URL=$url/$copy -e BACKUP_KEY_FILE=$key db sh -s -- "${file%% *}" < infrastructure/scripts/restore.sh
echo "   $(($(date +%s) - started)) seconds for both"
echo '3. A wrong key, a damaged file and a database in use are refused'
in_db db sh -c "echo another-key > $key.wrong; head -c -20 ${file%% *} > $work/damaged.gpg; createdb ${copy}_2"
try() { in_db -e RESTORE_URL=$url/$1 -e BACKUP_KEY_FILE=$2 db sh -s -- "$3" < infrastructure/scripts/restore.sh > /dev/null 2>&1; }
if try "${copy}_2" "$key.wrong" "${file%% *}" || try "${copy}_2" "$key" "$work/damaged.gpg" || try "$copy" "$key" "${file%% *}"; then
  echo 'One of them was accepted' >&2
  exit 1
fi
left=$(in_db db psql -d "${copy}_2" -qAt -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")
[ "$left" = 0 ] || { echo 'A refused file left something behind' >&2; exit 1; }
echo '4. Compare every table'
# The signs of life change every few seconds.
counts="SELECT format('SELECT %L t, count(*) n, md5(string_agg(x::text, %L ORDER BY x::text)) h FROM %I x', tablename, ',', tablename)
  FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('system_signals', 'spatial_ref_sys') ORDER BY tablename \\gexec"
# Runs the query on standard input in both databases. Stops if the answers differ or are empty, else prints how many lines are the same.
same() {
  query=$(cat)
  for d in "$from" "$copy"; do
    printf '%s\n' "$query" | in_db db psql -d "$d" -qAt -v ON_ERROR_STOP=1 > "/tmp/$d.txt"
  done
  if ! cmp "/tmp/$from.txt" "/tmp/$copy.txt" >&2; then
    diff "/tmp/$from.txt" "/tmp/$copy.txt" | head -20 >&2
    exit 1
  fi
  [ -s "/tmp/$copy.txt" ] || { echo 'Nothing was compared' >&2; exit 1; }
  lines=$(wc -l < "/tmp/$copy.txt")
  echo $((lines))
}
n=$(printf '%s\n' "$counts" | same)
echo "   $n tables are the same, row by row"
echo '5. Compare the rules of the database'
# Only those of Kramik: the map extension and PostgreSQL bring their own.
n=$(echo "SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint
  WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2;" | same)
echo "   $n rules"
n=$(echo "SELECT pg_get_triggerdef(t.oid), tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid = tgrelid
  WHERE NOT tgisinternal AND relnamespace = 'public'::regnamespace ORDER BY 1;" | same)
echo "   $n triggers"
n=$(echo "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1;" | same)
echo "   $n indexes"
n=$(echo "SELECT p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE pronamespace = 'public'::regnamespace
  AND prokind = 'f' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') ORDER BY 1;" | same)
echo "   $n functions"
entries=$(in_db db psql -d "$copy" -qAt -c 'SELECT count(*) FROM audit_events')
if [ "$entries" -gt 0 ] && in_db db psql -d "$copy" -qAt -v ON_ERROR_STOP=1 -c "UPDATE audit_events SET action = action" 2> /dev/null; then
  echo 'The history in the copy could be changed' >&2
  exit 1
fi
