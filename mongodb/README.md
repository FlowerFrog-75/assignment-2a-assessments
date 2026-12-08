# MongoDB

The app's database: MongoDB 8 Community, run by you in Docker (or installed natively). No hosted service.

| File | Purpose |
| --- | --- |
| `docker-compose.yml` | The server: login required, data in a volume, health check |
| `.env.example` | Template for `mongodb/.env` (root and app passwords, port, bind address) |
| `init/01-create-app-user.js` | Creates the app's user (read and write on the app's databases, no user management) |
| `mongod.conf` | Config for a native install |
| `backup.sh` / `restore.sh` | Gzipped backups and restores |

## Quick start (Docker)

```bash
cp mongodb/.env.example mongodb/.env   # replace both passwords, e.g. openssl rand -hex 24
cp .env.example .env.local             # put the same app password in MONGODB_URI
pnpm db:up
pnpm dev:full                          # http://localhost:4000/api/health should show mongo ok
```

The first start of an empty volume creates two accounts: **root** for maintenance only, and **app**, the only one the API uses. It reads and writes the platform database (`digital_skills_wallet_platform`) and one database per school (`digital_skills_wallet_school_<name>`), so it has `readWriteAnyDatabase`; it can't manage users or server settings. Changing the passwords in `mongodb/.env` later doesn't change them in MongoDB (see Troubleshooting).

## On a server

Use the same Docker setup with strong passwords. Keep `MONGO_BIND_IP=127.0.0.1` if the app runs on the same server.

If the app is on another server, set `MONGO_BIND_IP` to the database server's private IP and allow port 27017 from the app server only, in your cloud firewall. Docker bypasses `ufw` for published ports, so the bind IP is what protects it. Never use `0.0.0.0` on a machine with a public IP. Use TLS, a VPN or an SSH tunnel across networks you don't control.

Run `NODE_ENV=production pnpm db:indexes` on each deploy.

## Native install (Ubuntu 24.04)

```bash
curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc | sudo gpg -o /usr/share/keyrings/mongodb-server-8.0.gpg --dearmor
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/8.0 multiverse" | sudo tee /etc/apt/sources.list.d/mongodb-org-8.0.list
sudo apt-get update && sudo apt-get install -y mongodb-org
sudo cp mongodb/mongod.conf /etc/mongod.conf
sudo systemctl enable --now mongod
mongosh admin --eval 'db.createUser({ user: "dsw_admin", pwd: passwordPrompt(), roles: ["root"] })'
MONGO_APP_DB=digital_skills_wallet MONGO_APP_USERNAME=dsw_app MONGO_APP_PASSWORD='<app password>' \
  mongosh "mongodb://dsw_admin@127.0.0.1:27017/admin" mongodb/init/01-create-app-user.js
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm db:up` / `db:down` | Start (waits until healthy) / stop. Data is kept |
| `pnpm db:logs` / `db:shell` | Follow logs / open `mongosh` as the app user |
| `pnpm db:indexes` | Create missing indexes and remove stale ones |
| `pnpm db:backup` | Backup to `mongodb/backups/` |
| `./mongodb/backup.sh /srv/backups` | Backup to another folder |
| `./mongodb/restore.sh <file>` | Restore. Replaces the current database |

`docker compose -f mongodb/docker-compose.yml down -v` deletes all data.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `MONGODB_URI is not set` | Create `.env.local` from `.env.example` |
| `ECONNREFUSED 127.0.0.1:27017` | Run `pnpm db:up`, or fix the host or port in `MONGODB_URI` |
| `Authentication failed` | The password in `MONGODB_URI` doesn't match `MONGO_APP_PASSWORD`, or `authSource` is missing |
| New passwords in `mongodb/.env` don't work | Accounts are only created on first start. Change it in MongoDB: `docker compose -f mongodb/docker-compose.yml exec mongodb mongosh -u <root user> -p --authenticationDatabase admin`, then `db.getSiblingDB("digital_skills_wallet").changeUserPassword("dsw_app", "<new>")` |
| Port 27017 in use | Set `MONGO_PORT=27018` in `mongodb/.env` and update `MONGODB_URI` |
