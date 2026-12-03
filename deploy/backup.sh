#!/usr/bin/env bash
# ./deploy/backup.sh /srv/dsw-backups
# MongoDB, Fabric keys and ledger volumes, and deploy/.env. Keeps 14 days; copy it off the server too.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-$repo/.backups}"
stamp="$(date +%Y%m%d-%H%M%S)"
dir="$out/$stamp"
mkdir -p "$dir"
umask 077

"$repo/mongodb/backup.sh" "$dir" >/dev/null
tar -czf "$dir/fabric-organizations.tar.gz" -C "$repo/fabric" organizations
[ -f "$repo/deploy/.env" ] && cp "$repo/deploy/.env" "$dir/deploy.env"

# The ledger can also be rebuilt with `pnpm ledger:sync --resync`.
for volume in $(docker volume ls --format '{{.Name}}' | grep '^dsw-fabric_'); do
  docker run --rm -v "$volume:/data:ro" -v "$dir:/backup" alpine tar -czf "/backup/$volume.tar.gz" -C /data .
done

chmod -R go-rwx "$dir"
find "$out" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
echo "Backup written to $dir ($(du -sh "$dir" | cut -f1))"
