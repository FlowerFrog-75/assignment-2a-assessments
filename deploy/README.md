# Deploying

One Linux server running everything in Docker. Caddy handles HTTPS; the app, MongoDB and Fabric only listen locally.

```
Internet ─443─▶ Caddy ─▶ app (:4000) ─▶ MongoDB (mongodb/)
                                     └▶ Fabric (fabric/)
```

## You need

- A Linux server with 2+ cores, 4 GB+ RAM and 40 GB+ disk
- Docker with the Compose plugin, Node.js 22 and pnpm
- A domain with a DNS A record pointing at the server
- Ports 80 and 443 open. Keep 27017, 7051 and 9051 closed.
- Outbound HTTPS to `api.anthropic.com` if you use the AI features

## Steps

1. **Get the code**

   ```bash
   sudo mkdir -p /opt/dsw && sudo chown "$USER" /opt/dsw
   git clone <repository-url> /opt/dsw && cd /opt/dsw
   pnpm install
   ```

2. **Start MongoDB.** Set strong, different passwords in `mongodb/.env`.

   ```bash
   cp mongodb/.env.example mongodb/.env
   pnpm db:up
   ```

3. **Start Fabric.** The first run takes a few minutes. Back up `fabric/organizations/`: it holds the school's keys.

   ```bash
   pnpm fabric:up
   pnpm fabric:status
   ```

4. **Configure the app** in `deploy/.env`:

   ```bash
   cp deploy/.env.example deploy/.env
   ```

   | Setting | Value |
   | --- | --- |
   | `DOMAIN` | e.g. `wallet.yourschool.edu.au` |
   | `APP_SECRET` | `openssl rand -hex 32`. Keep a copy somewhere safe. |
   | `MONGODB_URI` | The app user and password from `mongodb/.env`, host `mongodb` |
   | `APP_UID` / `APP_GID` | `id -u` and `id -g` of the user who ran `fabric:up` |
   | `ANTHROPIC_API_KEY` | Optional. Turns on the AI features. |
   | `SAMPLE_SCHOOL` | Leave unset on a real school's server |

5. **Start it**

   ```bash
   docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
   curl https://wallet.yourschool.edu.au/api/health
   ```

   Health should show `"status":"ok"`, with MongoDB and Fabric `ok`, and `ai.mode` set to `claude` if you added a key.

6. **Create the first admin.** Get the one-time setup code from the log, open your domain and choose **Set up your school**.

   ```bash
   docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs app | grep -A1 "setup code"
   ```

   Then, in the app: School Settings, then people (create them, or share the staff and class codes), then classes. To turn on AI marking help, use School Settings → AI assistant.

7. **Optional: starter questions** (28, pending teacher approval)

   ```bash
   docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec app node_modules/.bin/tsx server/scripts/starter-items.ts
   ```

8. **Backups.** Saves MongoDB, Fabric keys and ledger, and `deploy/.env`, keeping 14 days. Copy the folder off the server too.

   ```bash
   sudo mkdir -p /srv/dsw-backups && sudo chown "$USER" /srv/dsw-backups
   crontab -e   # 30 2 * * * /opt/dsw/deploy/backup.sh /srv/dsw-backups >> /var/log/dsw-backup.log 2>&1
   ```

   Restore the database with `mongodb/restore.sh <archive>`.

## Updating

```bash
cd /opt/dsw && git pull && pnpm install
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

Indexes are checked at start-up. On shutdown, AI jobs still running are marked failed so teachers can start them again.

## Checks

- `pnpm ledger:verify` compares the ledger with the database. It's read-only and safe to run from cron.
- Coins are written to the ledger on release and retried every 5 minutes if Fabric is down. Admins see each coin's status under **Skill Coins**.

## Demo servers only

Set `SAMPLE_SCHOOL=on`, start on an empty database, then:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec app node_modules/.bin/tsx server/scripts/sample-school.ts --i-understand
```

Sample accounts use `password123` and skip 2FA. Never turn this on for a real school.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Certificate error | Check DNS and ports 80/443, then `docker compose ... logs caddy` |
| Health: MongoDB not ok | `pnpm db:up`; check `MONGODB_URI` matches `mongodb/.env` |
| Health: Fabric not ok | `pnpm fabric:status`; check `APP_UID`/`APP_GID` own `fabric/organizations` |
| AI buttons disabled | Set `ANTHROPIC_API_KEY` and restart; health should show `ai.mode: "claude"` |
| AI job fails with "key was rejected" | The key is wrong or revoked |
| Lost 2FA phone | Admin → Users → **Reset 2FA** |
| Forgotten password | Admin → Users → **Reset password** |
| Only admin locked out | `exec app node_modules/.bin/tsx server/scripts/create-admin.ts --email <email> --reset-password` |
| `APP_SECRET` lost | Set a new one; an admin resets every staff member's 2FA |
