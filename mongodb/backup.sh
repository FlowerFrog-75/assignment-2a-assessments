#!/usr/bin/env bash
# ./mongodb/backup.sh [folder]   writes dsw-<timestamp>.archive.gz (default folder: mongodb/backups)
# Includes the platform database and every school's database.
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
out_dir="${1:-$script_dir/backups}"
mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)" # resolve relative paths against where you ran the script
file="$out_dir/dsw-$(date +%Y%m%d-%H%M%S).archive.gz"

cd "$script_dir" # docker compose finds docker-compose.yml and .env here

# Credentials come from the container's environment, so they never show in the host's process list.
docker compose exec -T mongodb sh -c '
  mongodump --quiet --archive --gzip \
    --username "$MONGO_INITDB_ROOT_USERNAME" \
    --password "$MONGO_INITDB_ROOT_PASSWORD" \
    --authenticationDatabase admin \
    --nsInclude "$MONGO_APP_DB*.*"
' > "$file"

echo "Backup written to $file ($(du -h "$file" | cut -f1))"
