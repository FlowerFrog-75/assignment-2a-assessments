#!/usr/bin/env bash
# Installs the Digital Skills Wallet on an Ubuntu or Debian server, in one go:
#
#   curl -fsSL https://raw.githubusercontent.com/FlowerFrog-75/assignment-2a-assessments/main/install.sh -o install.sh && sudo bash install.sh
#
# It asks a few questions, then sets up the database, the blockchain, the app, HTTPS,
# nightly backups and the `dsw` command. Running it again on an installed server updates it.
# For an unattended install, give the answers as DSW_DOMAIN, DSW_KANAVOOGLE_FIRST,
# DSW_KANAVOOGLE_LAST, DSW_KANAVOOGLE_EMAIL, DSW_KANAVOOGLE_PASSWORD, DSW_AI_KEY and DSW_YES=yes.
set -euo pipefail

REPO_URL="${DSW_REPO:-https://github.com/FlowerFrog-75/assignment-2a-assessments.git}"
DIR="${DSW_DIR:-/opt/dsw}"
LOG="/var/log/dsw-install.log"

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
good() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
fail() {
  printf '\n\033[31mThe installation stopped: %s\033[0m\n' "$1" >&2
  [ -n "${2:-}" ] && printf '%s\n' "$2" >&2
  printf 'Details are in %s. Nothing you entered is lost; fix the problem and run the installer again.\n' "$LOG" >&2
  exit 1
}
answer() {
  # answer <ENV_VAR> <question> <default>: the variable's value if set, otherwise asks.
  local var="$1" reply
  if [ -n "${!var+x}" ]; then printf '%s' "${!var}"; return; fi
  read -r -p "  $2${3:+ [$3]}: " reply </dev/tty
  printf '%s' "${reply:-${3:-}}"
}
secret() {
  # secret <ENV_VAR> <prompt>: like answer, without showing what is typed.
  local var="$1" reply
  if [ -n "${!var+x}" ]; then printf '%s' "${!var}"; return; fi
  read -r -s -p "  $2: " reply </dev/tty
  echo >&2
  printf '%s' "$reply"
}
run() { "$@" >>"$LOG" 2>&1; }

[ "$(id -u)" -eq 0 ] || { echo "Run the installer with sudo: sudo bash install.sh"; exit 1; }
: >"$LOG"
chmod 600 "$LOG"

echo
echo "Digital Skills Wallet installer"
echo "This takes about 10 minutes. You'll be asked a few questions first."

# --- Already installed? Then this is an update. ---
if [ -f "$DIR/deploy/.env" ]; then
  step "The Digital Skills Wallet is already installed in $DIR"
  echo "  Press Enter to update it and keep all its data."
  echo "  Or type DELETE to remove it completely (every school's data and the blockchain) and install from the beginning."
  echo "  A last backup is made first, in /var/backups/dsw."
  if [ "$(answer DSW_EXISTING_INSTALL "Your choice" "")" = DELETE ]; then
    # Done here rather than by the installed dsw command, which may be older than this installer.
    if bash "$DIR/deploy/backup.sh" /var/backups/dsw >>"$LOG" 2>&1; then good "Made a last backup in /var/backups/dsw"; else warn "Couldn't make a last backup (carrying on)"; fi
    docker compose -f "$DIR/deploy/docker-compose.yml" --env-file "$DIR/deploy/.env" down -v --remove-orphans >>"$LOG" 2>&1 || true
    docker compose -f "$DIR/mongodb/docker-compose.yml" down -v --remove-orphans >>"$LOG" 2>&1 || true
    (cd "$DIR/fabric" && bash network.sh clean) >>"$LOG" 2>&1 || true
    rm -f /etc/cron.d/dsw-backup /usr/local/bin/dsw
    rm -rf "$DIR"
    good "Removed the old install. Its backups are kept in /var/backups/dsw"
    DSW_DELETE_OLD_INSTALL=DELETE # anything left over is removed below without asking again
  else
    exec "$DIR/deploy/dsw" update
  fi
fi

# --- This server ---
step "Checking this server"
. /etc/os-release 2>/dev/null || true
case "${ID:-}" in
  ubuntu|debian) good "${PRETTY_NAME:-$ID}" ;;
  *) warn "This installer is made for Ubuntu or Debian (found ${PRETTY_NAME:-unknown})."
     [ "$(answer DSW_YES "Try anyway? (yes/no)" no)" = yes ] || exit 1 ;;
esac
mem_gb=$(awk '/MemTotal/ {printf "%d", $2/1024/1024 + 0.5}' /proc/meminfo)
[ "$mem_gb" -ge 4 ] && good "${mem_gb} GB memory" || warn "Only ${mem_gb} GB memory: 4 GB or more is recommended."
free_gb=$(df -BG --output=avail / | tail -1 | tr -dc '0-9')
[ "$free_gb" -ge 10 ] || fail "only ${free_gb} GB of disk space is free; at least 20 GB is needed." "Ask your server provider for a bigger disk."
[ "$free_gb" -ge 20 ] && good "${free_gb} GB disk free" || warn "Only ${free_gb} GB disk free: 20 GB or more is recommended."
IS_WSL=no
grep -qi microsoft /proc/version 2>/dev/null && IS_WSL=yes

# --- An earlier Digital Skills Wallet (a trial, a test, or an install that didn't finish)? ---
# It uses the same container names and ports, and its database and blockchain would clash.
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  old_containers="$(docker ps -a --format '{{.Names}}' | grep -E '^dsw-(app|mongodb|fabric)-' || true)"
  old_volumes="$(docker volume ls -q | grep -E '^dsw-(app|mongodb|fabric)_' || true)"
  old_networks="$(docker network ls --format '{{.Name}}' | grep -xE 'dsw-fabric|dsw-mongodb_default|dsw-app_web' || true)"
  if [ -n "$old_containers$old_volumes$old_networks" ]; then
    lines() { if [ -n "$1" ]; then printf '%s\n' "$1" | wc -l; else echo 0; fi; }
    step "Found an earlier Digital Skills Wallet on this computer"
    echo "  It's from a trial or test (for example a ~/dsw folder), or an install that didn't finish."
    echo "  It uses the same names and ports, so it has to be removed first."
    echo "  Its accounts, results and blockchain records will be deleted."
    echo "  ($(lines "$old_containers") containers, $(lines "$old_volumes") data volumes)"
    [ "$(answer DSW_DELETE_OLD_INSTALL "Type DELETE to remove it" "")" = DELETE ] \
      || fail "the earlier install is still there. Nothing was changed." "Run the installer again and type DELETE when asked."
    [ -z "$old_containers" ] || printf '%s\n' "$old_containers" | xargs docker rm -f >>"$LOG" 2>&1 || true
    [ -z "$old_volumes" ] || printf '%s\n' "$old_volumes" | xargs docker volume rm >>"$LOG" 2>&1 || true
    [ -z "$old_networks" ] || printf '%s\n' "$old_networks" | xargs docker network rm >>"$LOG" 2>&1 || true
    # Files a half-finished run of this installer generated for the blockchain.
    rm -rf "$DIR/fabric/organizations" "$DIR/fabric/channel-artifacts" "$DIR/fabric/packages" "$DIR/fabric/.env" "$DIR/mongodb/.env"
    if docker ps -a --format '{{.Names}}' | grep -qE '^dsw-(app|mongodb|fabric)-' || docker volume ls -q | grep -qE '^dsw-(app|mongodb|fabric)_'; then
      fail "part of the earlier install couldn't be removed." "Restart Docker (or the computer) and run the installer again."
    fi
    good "Removed it. You can also delete its old folder (for example ~/dsw)."
  fi
fi

# --- Ports 80 and 443: say exactly what is using them. ---
command -v ss >/dev/null 2>&1 || run apt-get install -y iproute2 || true
command -v ss >/dev/null 2>&1 || warn "Couldn't check ports 80 and 443 (the ss tool is missing)."
for port in 80 443; do
  line="$(ss -ltnpH "sport = :$port" 2>/dev/null | head -1)"
  [ -n "$line" ] || continue
  prog="$(printf '%s' "$line" | grep -o 'users:(("[^"]*"' | cut -d'"' -f2 || true)"
  pid="$(printf '%s' "$line" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)"
  container=""
  if command -v docker >/dev/null 2>&1; then
    container="$(docker ps --filter "publish=$port" --format '{{.Names}}' 2>/dev/null | head -1 || true)"
  fi
  if [ -n "$container" ]; then
    fail "the Docker container \"$container\" is using port $port." "Stop it with: sudo docker stop $container   (so it doesn't start again: sudo docker update --restart=no $container), then run the installer again."
  fi
  case "$prog" in
    apache2|httpd|nginx|caddy|lighttpd)
      fail "the web server \"$prog\" is using port $port." "Stop it with: sudo systemctl disable --now $prog   then run the installer again." ;;
  esac
  hint="Stop that program, or ask whoever set up this computer, then run the installer again."
  [ "$IS_WSL" = yes ] && hint="$hint On Windows, programs such as IIS, Skype or another copy of Docker can also hold port $port."
  fail "${prog:-another program}${pid:+ (process $pid)} is using port $port." "$hint"
done
good "Ports 80 and 443 are free"

# --- Questions ---
step "A few questions"
public_ip="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
if [ "$IS_WSL" = yes ]; then
  echo "  This looks like Windows (WSL). Press Enter to use localhost: only this computer can open it."
  DOMAIN="$(answer DSW_DOMAIN "Web address" "localhost")"
else
  echo "  What web address will people use, for example wallet.kanavoogle.com?"
  echo "  Its DNS must point to this server ($public_ip). Leave it blank to use the IP address"
  echo "  instead (browsers will show a certificate warning until you add a web address)."
  DOMAIN="$(answer DSW_DOMAIN "Web address" "")"
fi
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
if [ -z "$DOMAIN" ]; then
  DOMAIN="$public_ip"
  warn "Using https://$DOMAIN with a self-signed certificate."
else
  resolved="$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}' || true)"
  if [ "$DOMAIN" = localhost ]; then
    warn "Using https://localhost: only this computer can open it."
  elif [ "$resolved" != "$public_ip" ]; then
    warn "$DOMAIN points to ${resolved:-nothing} instead of this server ($public_ip)."
    warn "HTTPS won't work until its DNS A record points here. You can fix that later."
    [ "$(answer DSW_YES "Continue anyway? (yes/no)" yes)" = yes ] || exit 1
  else
    good "$DOMAIN points to this server"
  fi
fi

echo
echo "  The first Kanavoogle account (they can add colleagues and schools later):"
K_FIRST="$(answer DSW_KANAVOOGLE_FIRST "First name" "")"
K_LAST="$(answer DSW_KANAVOOGLE_LAST "Last name" "")"
K_EMAIL="$(answer DSW_KANAVOOGLE_EMAIL "Email" "")"
[ -n "$K_FIRST" ] && [ -n "$K_LAST" ] && [[ "$K_EMAIL" == *@*.* ]] || fail "a first name, last name and email are needed."
echo "  Choose a password (10 or more characters), or press Enter to get a temporary one."
K_PASSWORD="$(secret DSW_KANAVOOGLE_PASSWORD "Password")"
if [ -n "$K_PASSWORD" ]; then
  [ "${#K_PASSWORD}" -ge 10 ] || fail "the password must be at least 10 characters."
  if [ -z "${DSW_KANAVOOGLE_PASSWORD+x}" ]; then
    again="$(secret DSW_UNUSED_CONFIRM "Password again")"
    [ "$K_PASSWORD" = "$again" ] || fail "the two passwords didn't match."
  fi
fi

echo
echo "  Optional: an Anthropic API key turns on the AI assistant. Press Enter to skip;"
echo "  you can add one later on Kanavoogle's System Status page, or with: sudo dsw set-ai-key"
AI_KEY="$(secret DSW_AI_KEY "API key")"

# --- Software ---
step "Installing the software this needs"
if ! command -v git >/dev/null || ! command -v curl >/dev/null || ! command -v openssl >/dev/null; then
  run apt-get update && run apt-get install -y git curl openssl ca-certificates || fail "couldn't install git, curl and openssl."
fi
good "git, curl, openssl"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh && run sh /tmp/get-docker.sh || fail "couldn't install Docker." "Check this server can reach the internet."
  rm -f /tmp/get-docker.sh
fi
run systemctl enable --now docker || true
docker compose version >/dev/null 2>&1 || fail "Docker Compose isn't available." "Install the docker-compose-plugin package, then run the installer again."
good "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null)"

# --- Code ---
step "Downloading the Digital Skills Wallet"
if [ -d "$DIR/.git" ]; then
  run git -C "$DIR" pull --ff-only || fail "couldn't update the code in $DIR."
else
  run git clone "$REPO_URL" "$DIR" || fail "couldn't download the code." "Check this server can reach github.com."
fi
cd "$DIR"
good "Version $(git rev-parse --short HEAD) in $DIR"

# --- Database ---
step "Setting up the database"
if docker volume inspect dsw-mongodb_mongo-data >/dev/null 2>&1 && [ ! -f mongodb/.env ]; then
  warn "This server already has a Digital Skills Wallet database from an earlier install."
  warn "Its passwords aren't known to this installer, so it can't be kept."
  [ "$(answer DSW_DELETE_OLD_DATABASE "Type DELETE to remove it and start fresh" "")" = DELETE ] || fail "the old database is still there." "To keep it, copy its mongodb/.env into $DIR/mongodb/ and run the installer again."
  run docker compose -f mongodb/docker-compose.yml down -v || true
  run docker volume rm dsw-mongodb_mongo-data dsw-mongodb_mongo-config || true
fi
if [ ! -f mongodb/.env ]; then
  cp mongodb/.env.example mongodb/.env
  sed -i "s/change-me-root-password/$(openssl rand -hex 24)/; s/change-me-app-password/$(openssl rand -hex 24)/" mongodb/.env
  chmod 600 mongodb/.env
fi
run docker compose -f mongodb/docker-compose.yml up -d --wait || fail "the database didn't start." "Run: docker compose -f $DIR/mongodb/docker-compose.yml logs"
# Make sure the app's account can sign in (catches a database left by an earlier install).
docker compose -f mongodb/docker-compose.yml exec -T mongodb sh -c 'mongosh --quiet -u "$MONGO_APP_USERNAME" -p "$MONGO_APP_PASSWORD" --authenticationDatabase "$MONGO_APP_DB" --eval "db.runCommand({ping:1}).ok"' >>"$LOG" 2>&1 \
  || fail "the database is running but rejects the new password (it was created by an earlier install)." "Remove it with: docker compose -f $DIR/mongodb/docker-compose.yml down -v   then run the installer again."
good "Database running"

# --- Blockchain ---
step "Setting up the blockchain (the first time downloads about 1.5 GB)"
run bash fabric/network.sh up || fail "the blockchain didn't start." "The last lines of $LOG say why. To start it from scratch: bash $DIR/fabric/network.sh clean, then run the installer again."
# The app runs as user 1000 and must read the school organisation's signing key.
chown -R 1000:1000 fabric/organizations
good "Blockchain running (schools and Kanavoogle both endorse every coin)"

# --- App ---
step "Starting the app"
cp deploy/.env.example deploy/.env
APP_PW="$(grep '^MONGO_APP_PASSWORD=' mongodb/.env | cut -d= -f2)"
sed -i "s|^DOMAIN=.*|DOMAIN=$DOMAIN|; s|^APP_SECRET=.*|APP_SECRET=$(openssl rand -hex 32)|; s|dsw_app:change-me@|dsw_app:$APP_PW@|; s|^APP_UID=.*|APP_UID=1000|; s|^APP_GID=.*|APP_GID=1000|" deploy/.env
[ -n "$AI_KEY" ] && printf 'ANTHROPIC_API_KEY=%s\n' "$AI_KEY" >>deploy/.env
chmod 600 deploy/.env
mkdir -p deploy/data/status
dc() { docker compose -f deploy/docker-compose.yml --env-file deploy/.env "$@"; }
if [ "${DSW_SKIP_BUILD:-}" = 1 ]; then run dc up -d; else APP_VERSION="$(git rev-parse --short HEAD)" run dc up -d --build; fi || fail "the app didn't build." "The last lines of $LOG say why."
for _ in $(seq 1 60); do
  dc exec -T app node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>r.text()).then(console.log)" 2>/dev/null | grep -q '"status":"ok"' && break
  sleep 3
done
dc exec -T app node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>r.text()).then(console.log)" 2>/dev/null | grep -q '"status":"ok"' \
  || fail "the app started but isn't healthy." "Run: sudo $DIR/deploy/dsw status"
good "App running behind HTTPS"

# --- First Kanavoogle account ---
step "Creating the Kanavoogle account"
if [ -n "$K_PASSWORD" ]; then
  printf '%s\n' "$K_PASSWORD" | dc exec -T app node_modules/.bin/tsx server/scripts/create-kanavoogle-user.ts --email "$K_EMAIL" --first "$K_FIRST" --last "$K_LAST" --password-stdin >>"$LOG" 2>&1 \
    || fail "couldn't create the Kanavoogle account." "Try later with: sudo dsw add-kanavoogle-user"
  K_SHOWN="(the password you chose)"
else
  out="$(dc exec -T app node_modules/.bin/tsx server/scripts/create-kanavoogle-user.ts --email "$K_EMAIL" --first "$K_FIRST" --last "$K_LAST" 2>&1)" \
    || fail "couldn't create the Kanavoogle account." "Try later with: sudo dsw add-kanavoogle-user"
  K_SHOWN="$(printf '%s' "$out" | grep -o 'Temporary password: .*' | cut -d' ' -f3)"
fi
good "$K_EMAIL"

# --- Looking after it ---
step "Setting up backups and the dsw command"
chmod +x deploy/dsw deploy/backup.sh mongodb/backup.sh mongodb/restore.sh
ln -sf "$DIR/deploy/dsw" /usr/local/bin/dsw
cat >/etc/cron.d/dsw-backup <<EOF
# Digital Skills Wallet: nightly backup (see: sudo dsw help)
30 2 * * * root /usr/local/bin/dsw backup >> /var/log/dsw-backup.log 2>&1
EOF
run /usr/local/bin/dsw backup && good "First backup made in /var/backups/dsw" || warn "The first backup didn't work. Try: sudo dsw backup"
good "Nightly backups at 2:30"
if [ "$IS_WSL" = yes ] && ! pgrep -x cron >/dev/null 2>&1; then
  warn "On Windows (WSL), nightly backups only run while cron is running: sudo service cron start"
  warn "Or back up by hand now and then: sudo dsw backup"
fi

summary="/root/dsw-install-summary.txt"
cat >"$summary" <<EOF
Digital Skills Wallet: installed $(date)

Web address:  https://$DOMAIN
Kanavoogle:   $K_EMAIL
Password:     $K_SHOWN

Next:
  1. Open https://$DOMAIN and sign in. You'll set up an authenticator app
     (Microsoft Authenticator, Google Authenticator or similar) the first time.
  2. On the Schools page, add each school. Give its administrator the
     temporary password shown.

Looking after the server (always with sudo):
  sudo dsw status    is everything working?
  sudo dsw backup    back up now (also runs every night at 2:30)
  sudo dsw update    install the latest version
  sudo dsw help      everything else

Backups are in /var/backups/dsw. Copy them somewhere else now and then.
Settings and passwords are in $DIR/deploy/.env and $DIR/mongodb/.env: keep a copy somewhere safe.
EOF
chmod 600 "$summary"

echo
printf '\033[1;32mThe Digital Skills Wallet is installed.\033[0m\n\n'
sed -n '3,12p' "$summary"
echo
echo "This summary is saved in $summary (only root can read it)."
