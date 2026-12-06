# Deploying

Everything runs in Docker. Caddy handles HTTPS; the app, MongoDB and Fabric only listen locally.

```
Internet ─443─▶ Caddy ─▶ app (:4000) ─▶ MongoDB (mongodb/)
                                     └▶ Fabric (fabric/)
```

## You need

- **A server:** Linux with 2+ cores, 4 GB+ RAM and 40 GB+ disk, a domain with a DNS A record pointing at it, ports 80 and 443 open (keep 27017, 7051 and 9051 closed).
- **Or, to try it on one computer:** Windows with Docker Desktop and WSL (see [On a Windows PC](#on-a-windows-pc)).
- Docker with the Compose plugin, Git and a bash shell. Node.js isn't needed on the machine.
- Internet access while installing (Docker images and npm packages), and to `api.anthropic.com` if you use the AI features.

Some commands below use `dsw` as a shortcut. Set it up once in each new terminal, from the project folder:

```bash
alias dsw='docker compose -f deploy/docker-compose.yml --env-file deploy/.env'
```

## Steps

1. **Get the code**

   ```bash
   sudo mkdir -p /opt/dsw && sudo chown "$USER" /opt/dsw
   git clone https://github.com/FlowerFrog-75/assignment-2a-assessments.git /opt/dsw && cd /opt/dsw
   ```

2. **Start MongoDB** with two random passwords:

   ```bash
   cp mongodb/.env.example mongodb/.env
   sed -i "s/change-me-root-password/$(openssl rand -hex 24)/; s/change-me-app-password/$(openssl rand -hex 24)/" mongodb/.env
   docker compose -f mongodb/docker-compose.yml up -d --wait
   ```

3. **Start Fabric.** The first run downloads about 1.5 GB and takes a few minutes. Back up `fabric/organizations/`: it holds the school's keys.

   ```bash
   bash fabric/network.sh up
   ```

4. **Configure the app.** This fills `deploy/.env` with the domain, a new `APP_SECRET`, the database password from step 2 and your user ID (the owner of `fabric/organizations`):

   ```bash
   cp deploy/.env.example deploy/.env
   APP_PW=$(grep '^MONGO_APP_PASSWORD=' mongodb/.env | cut -d= -f2) && sed -i "s|^DOMAIN=.*|DOMAIN=wallet.yourschool.edu.au|; s|^APP_SECRET=.*|APP_SECRET=$(openssl rand -hex 32)|; s|dsw_app:change-me@|dsw_app:$APP_PW@|; s|^APP_UID=.*|APP_UID=$(id -u)|; s|^APP_GID=.*|APP_GID=$(id -g)|" deploy/.env
   ```

   Keep a copy of `APP_SECRET` somewhere safe: if it's lost, every staff member has to set up 2FA again. For the AI features, uncomment `ANTHROPIC_API_KEY=` and add your key. Leave `SAMPLE_SCHOOL` unset on a real school's server.

5. **Start it.** The first build takes a few minutes.

   ```bash
   docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
   curl https://wallet.yourschool.edu.au/api/health
   ```

   Health should show `"status":"ok"`, MongoDB and Fabric `ok`, and `ai.mode` `claude` if you added a key.

6. **Create the school and first admin.** Get the one-time setup code, open your domain and choose **Set up your school**. You'll then be asked to set up 2FA with an authenticator app.

   ```bash
   dsw logs app | grep -A1 "setup code"
   ```

   Then in the app: School Settings, then people (create them, or share the staff and class codes), then classes. AI marking help is under School Settings → AI assistant.

7. **Optional: starter questions** (28, pending teacher approval)

   ```bash
   dsw exec app node_modules/.bin/tsx server/scripts/starter-items.ts
   ```

8. **Backups.** Saves MongoDB, the Fabric keys and ledger, and `deploy/.env`, keeping 14 days. Copy the folder off the server too.

   ```bash
   sudo mkdir -p /srv/dsw-backups && sudo chown "$USER" /srv/dsw-backups
   crontab -e   # 30 2 * * * /opt/dsw/deploy/backup.sh /srv/dsw-backups >> /var/log/dsw-backup.log 2>&1
   ```

   Restore the database with `bash mongodb/restore.sh <backup>/dsw-<date>.archive.gz`. It replaces the current database.

Every container restarts on its own after a reboot.

## On a Windows PC

For trying it out or a demo. It's only reachable from that PC, while it's on.

1. Install Docker Desktop (WSL 2 backend). In PowerShell as administrator, run `wsl --install -d Ubuntu`, then open Ubuntu and create a user.
2. Docker Desktop → **Settings → Resources → WSL integration** → turn on Ubuntu.
3. Make sure nothing else uses ports 80 or 443.
4. In the **Ubuntu** window (not PowerShell), clone into your Linux home folder, not `C:`, so the scripts keep Linux line endings:

   ```bash
   git clone https://github.com/FlowerFrog-75/assignment-2a-assessments.git ~/dsw && cd ~/dsw
   ```

5. Follow steps 2 to 7 above, with `DOMAIN=localhost` in step 4. Open **https://localhost**. The browser warns about the certificate because Caddy made it just for this PC: choose **Advanced → Continue**. Use `curl -k https://localhost/api/health` for the health check.

## Updating

```bash
cd /opt/dsw && git pull
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

Indexes are checked at start-up. On shutdown, AI jobs still running are marked failed so teachers can start them again.

## Checks

- `dsw exec app node_modules/.bin/tsx server/scripts/ledger-verify.ts` compares the ledger with the database (add `--probe` to check Kanavoogle can't issue coins). It's read-only and safe to run from cron.
- Coins are written to the ledger on release and retried every 5 minutes if Fabric is down. Admins see each coin's status under **Skill Coins**.

## Demo servers only

Set `SAMPLE_SCHOOL=on` in `deploy/.env`, run `dsw up -d`, then on an empty database:

```bash
dsw exec app node_modules/.bin/tsx server/scripts/sample-school.ts --i-understand --url https://wallet.yourschool.edu.au
```

Sample accounts use `password123` and skip 2FA. Never turn this on for a real school.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Certificate error (server) | Check DNS and ports 80/443, then `dsw logs caddy` |
| "ports are not available" for 80 or 443 | Another program uses them; stop it and run `dsw up -d` |
| Fabric build says npm couldn't install | The machine can't reach `registry.npmjs.org`. Fix the connection (or proxy), then `bash fabric/network.sh clean` and `up` |
| `Found a partly created network` | `bash fabric/network.sh clean`, then `bash fabric/network.sh up` |
| Health: MongoDB not ok | `docker compose -f mongodb/docker-compose.yml up -d --wait`; check `MONGODB_URI` matches `mongodb/.env` |
| Health: Fabric not ok | `bash fabric/network.sh status`; check `APP_UID`/`APP_GID` match `id -u`/`id -g` |
| `docker: command not found` in Ubuntu (Windows) | Turn on WSL integration for Ubuntu in Docker Desktop |
| AI buttons disabled | Set `ANTHROPIC_API_KEY` and run `dsw up -d`; health should show `ai.mode: "claude"` |
| AI job fails with "key was rejected" | The key is wrong or revoked |
| Lost 2FA phone | Admin → Users → **Reset 2FA** |
| Forgotten password | Admin → Users → **Reset password** |
| Only admin locked out | `dsw exec app node_modules/.bin/tsx server/scripts/create-admin.ts --email <email> --reset-password` |
| `APP_SECRET` lost | Set a new one; an admin resets every staff member's 2FA |
