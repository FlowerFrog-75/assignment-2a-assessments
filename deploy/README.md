# Installing and running

One server runs everything in Docker: the database, the blockchain, the app and an HTTPS web server. Many schools share it, each with its own database.

```
Internet ─443─▶ Caddy (HTTPS) ─▶ app ─▶ MongoDB (platform + one database per school)
                                     └▶ Fabric (schools and Kanavoogle both endorse every coin)
```

## You need

- An Ubuntu or Debian server with 2+ cores, 4 GB+ memory and 20 GB+ free disk, reachable from the internet
- A web address (for example `wallet.kanavoogle.com`) with a DNS A record pointing at the server. Without one, the installer uses the server's IP address and browsers show a certificate warning.
- Ports 80 and 443 open to the internet. Nothing else needs to be open.

## Install

Sign in to the server and run:

```bash
curl -fsSL https://raw.githubusercontent.com/FlowerFrog-75/assignment-2a-assessments/main/install.sh -o install.sh && sudo bash install.sh
```

It asks for:
- the web address
- the first Kanavoogle person's name, email and password (or makes a temporary one)
- optionally, an Anthropic API key for the AI assistant

Then it does the rest in about 10 minutes:
- installs Docker if needed
- starts the database, the blockchain and the app
- gets an HTTPS certificate
- creates the Kanavoogle account
- makes a first backup and schedules one every night at 2:30
- installs the `dsw` command

The summary is saved in `/root/dsw-install-summary.txt`.

If something goes wrong, the installer says what to do. Fix it and run the same command again.

Running it on a server that's already installed asks what to do: press Enter to update it (all data is kept), or type DELETE to remove everything and install from the beginning. A last backup is made first, and backups are kept.

## First steps in the browser

1. Open the web address and sign in as Kanavoogle. You'll set up an authenticator app (Microsoft Authenticator, Google Authenticator or similar) the first time.
2. **Schools → Add a school.** Give the school's administrator the sign-in details shown; they choose their own password and set up 2FA at first sign-in.
3. The school's administrator adds staff and students (or shares the staff and class sign-up codes), creates classes, and teachers take it from there.

**Open school** lets Kanavoogle work inside a school, with a banner saying so. **System status** shows anything that needs attention, and **Blockchain check** compares every school with Kanavoogle's copy of the ledger.

## Looking after it

Always run `dsw` with `sudo`:

| Command | What it does |
| --- | --- |
| `sudo dsw status` | Is everything working? Start here. |
| `sudo dsw restart` | Start everything again |
| `sudo dsw backup` | Back up now (also runs every night at 2:30, into `/var/backups/dsw`) |
| `sudo dsw restore` | Put back a backup (asks before replacing anything) |
| `sudo dsw update` | Install the latest version |
| `sudo dsw logs` | Recent messages, to send to support |
| `sudo dsw add-kanavoogle-user` | Add a Kanavoogle account (also possible on the **Kanavoogle Team** page) |
| `sudo dsw reset-password <email>` | New temporary password for anyone who's locked out, including the last Kanavoogle account |
| `sudo dsw set-ai-key` | Turn on the AI assistant with a key kept on the server (checks it works afterwards). Easier: Kanavoogle's **System Status** page |
| `sudo dsw ai-check` | Check the AI assistant works, and say why if it doesn't |
| `sudo dsw ledger-check` | Compare every school with the blockchain |
| `sudo dsw test` | Run every test suite (school isolation, AI, end-to-end, blockchain audit) and save a dated report in `~/dsw-test-results/`. Test schools are made and deleted; real schools are only read |
| `sudo dsw sample-school` | Add the sample school for demos (never on a real school's server) |
| `sudo dsw uninstall` | Remove everything: every school's data, the blockchain and `/opt/dsw` (asks first, makes a last backup, keeps `/var/backups/dsw`) |

Copy `/var/backups/dsw` to another place now and then: a backup on the same server doesn't help if the server is lost. Keep a copy of `/opt/dsw/deploy/.env` and `/opt/dsw/mongodb/.env` somewhere safe too. They hold the passwords, and `APP_SECRET`: if it's lost, every staff member has to set up 2FA again.

## Trying it on a Windows PC

For a demo only: it's reachable just from that PC.

1. Install Docker Desktop and turn on **Settings → Resources → WSL integration** for Ubuntu (install Ubuntu with `wsl --install -d Ubuntu`).
2. In the Ubuntu window, run the install command above and press Enter to use `localhost` as the web address. If an earlier trial (for example a `~/dsw` folder) is still there, the installer offers to remove it first.
3. Open **https://localhost** and accept the certificate warning.

Nightly backups need cron running in WSL; run `sudo dsw backup` by hand instead.

## Demo servers only

To add the sample school (made-up students, password123 logins, no 2FA):

```bash
sudo dsw sample-school
```

It asks you to type SAMPLE, switches the sample logins on, builds the school and prints the logins. Never do this on a server that real schools use: the status page warns while sample logins are on. To switch them off again: `sudo dsw sample-school off`.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Installer: "...is using port 80" | The message names the program or Docker container and the command to stop it. Then run the installer again. |
| Want to start again from nothing | Run the install command and type DELETE when it asks, or `sudo dsw uninstall` and then the install command |
| Installer: "Found an earlier Digital Skills Wallet" | Type DELETE to remove the old trial or half-finished install (its data goes too), and the installer carries on |
| Installer: the database "rejects the new password" | A database from an earlier install is still there. The message gives the command to remove it. |
| Certificate warning in the browser | The web address's DNS doesn't point at the server yet, or you installed without one. Fix the DNS; Caddy gets the certificate on its own. |
| `dsw status` shows something not running | `sudo dsw restart`, then `sudo dsw status` again |
| Coins "waiting for the blockchain" | They retry every 5 minutes. If the number doesn't go down, `sudo dsw restart`. |
| Lost authenticator phone | Kanavoogle: Schools → **Reset a password**, or `sudo dsw reset-password <email>` |
| AI: "The AI service refused the request" or "run out of credit" | `sudo dsw ai-check` shows the reason. Out of credit: add credit in the Anthropic Console under Billing. |
| A whole school must stop using it | Kanavoogle: Schools → **Pause** (nothing is deleted) |
