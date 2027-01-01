#!/bin/sh
# Copies the whole database into one encrypted file and reports it to the health page.
#   DATABASE_URL=… BACKUP_KEY_FILE=/run/secrets/backup-key BACKUP_DIR=/backups sh backup.sh
# Runs where pg_dump and gpg exist, for example in the database image. The version of pg_dump must not be older
# than the server.
set -eu
: "${DATABASE_URL:?}" "${BACKUP_KEY_FILE:?}" "${BACKUP_DIR:?}"
[ -s "$BACKUP_KEY_FILE" ] || { echo 'The backup key is missing or empty' >&2; exit 1; }
umask 077
mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/kramik-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$file.part"' EXIT
# Every table as it was at one moment, while people keep booking.
pg_dump --format=custom --no-owner --no-privileges --file="$file.part" "$DATABASE_URL"
# A file that cannot be listed cannot be restored either.
tables=$(pg_restore --list "$file.part" | grep -c ' TABLE DATA ')
# Encrypted, and signed with the same key: gpg refuses a file that was changed.
export GNUPGHOME="$(mktemp -d)"
trap 'rm -rf "$file.part" "$file.gpg.part" "$GNUPGHOME"' EXIT
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_KEY_FILE" --cipher-algo AES256 \
  --symmetric --output "$file.gpg.part" "$file.part"
mv "$file.gpg.part" "$file.gpg"
bytes=$(wc -c < "$file.gpg" | tr -d ' ')
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<SQL
INSERT INTO system_signals (key, at, data) VALUES ('backup', now(), '{"bytes": $bytes, "tables": $tables}')
ON CONFLICT (key) DO UPDATE SET at = EXCLUDED.at, data = EXCLUDED.data;
SQL
echo "$file.gpg ($bytes bytes, $tables tables)"
