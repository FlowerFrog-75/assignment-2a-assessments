#!/usr/bin/env bash
# ./deploy/backup.sh [folder]   (default /var/backups/dsw; `sudo dsw backup` runs this)
# Every school's database, the Fabric keys and ledger, and the settings files. Keeps 14 days.
# Writes deploy/data/status/last-backup.json, which Kanavoogle's System status page reads.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:-/var/backups/dsw}"
stamp="$(date +%Y%m%d-%H%M%S)"
dir="$out/$stamp"
status_dir="$repo/deploy/data/status"
mkdir -p "$dir" "$status_dir"
umask 077

record() {
  # $1: true/false, $2: size
  printf '{"at":"%s","ok":%s,"folder":"%s","size":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$dir" "${2:-}" > "$status_dir/last-backup.json"
  chmod 644 "$status_dir/last-backup.json"
}
# A half-written backup is removed, so `dsw restore` never picks it.
trap 'record false; rm -rf "$dir"; echo "Backup FAILED. Run: sudo dsw status" >&2' ERR

"$repo/mongodb/backup.sh" "$dir" >/dev/null
tar -czf "$dir/fabric-organizations.tar.gz" -C "$repo/fabric" organizations
[ -f "$repo/deploy/.env" ] && cp "$repo/deploy/.env" "$dir/deploy.env"
[ -f "$repo/mongodb/.env" ] && cp "$repo/mongodb/.env" "$dir/mongodb.env"

# The ledger can also be rebuilt from the database with `ledger:sync --resync`.
for volume in $(docker volume ls --format '{{.Name}}' | grep '^dsw-fabric_'); do
  docker run --rm -v "$volume:/data:ro" -v "$dir:/backup" alpine tar -czf "/backup/$volume.tar.gz" -C /data .
done

chmod -R go-rwx "$dir"
find "$out" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
size="$(du -sh "$dir" | cut -f1)"
record true "$size"
echo "Backup written to $dir ($size)"
