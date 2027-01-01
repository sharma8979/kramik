#!/bin/sh
# Puts a backup into an EMPTY database. It refuses one that has tables, so it can never overwrite anything.
#   RESTORE_URL=… BACKUP_KEY_FILE=/run/secrets/backup-key sh restore.sh /backups/kramik-….dump.gpg
set -eu
: "${RESTORE_URL:?}" "${BACKUP_KEY_FILE:?}" "${1:?Name the backup file}"
umask 077
used=$(psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'spatial_ref_sys'")
[ "$used" = 0 ] || { echo "This database already has $used tables. Restore into an empty one" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GNUPGHOME="$work"
# Fails if the file was changed or the key is another one.
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_KEY_FILE" --output "$work/plain" --decrypt "$1"
# All or nothing.
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$RESTORE_URL" "$work/plain"
psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT 'restored: ' || (SELECT count(*) FROM bookings) || ' bookings, last change '
  || COALESCE((SELECT max(created_at)::text FROM outbox_events), 'none')"
