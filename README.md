# Digital Skills Wallet

Students sit assessments that measure seven core skills. Successful results become skill coins in a wallet the student owns and can share. Teachers build assessments, mark them and see results. One installation serves many schools, run by Kanavoogle.
Built for Kanavoogle (IFQ711, Team 01C): *Agentic AI enabled Authentic Assessments Design and Verification using Digital Skills Wallet*.

- `src/`: React front end (Vite, React 19, Tailwind v4)
- `server/`: Express API, MongoDB models, Fabric client, scripts ([server/README.md](server/README.md))
- `mongodb/`: self-hosted MongoDB ([mongodb/README.md](mongodb/README.md))
- `fabric/`: Hyperledger Fabric network that records the skill coins ([fabric/README.md](fabric/README.md))
- `deploy/`: installer, the `dsw` command, Docker setup with HTTPS and backups ([deploy/README.md](deploy/README.md))

## Install on a server

On an Ubuntu or Debian server, run this and answer the questions:

```bash
curl -fsSL https://raw.githubusercontent.com/FlowerFrog-75/assignment-2a-assessments/main/install.sh -o install.sh && sudo bash install.sh
```

Then open the web address, sign in as Kanavoogle and add schools. Day to day, `sudo dsw status` says whether everything is working. See [deploy/README.md](deploy/README.md).

## Roles

| Role | Signs in with | Can |
| --- | --- | --- |
| Kanavoogle | password + 2FA | Add, pause and reactivate schools, reset anyone's password, check every school against the blockchain, see system status. Opens a school to work in it as its administrator would. Not part of any school. |
| Administrator | password + 2FA | Run their school: settings, accounts and classes, all results, coins, the blockchain check and the audit log |
| Teacher | password + 2FA | Write questions and approve AI-generated ones, build and assign assessments, mark and release results, see their classes |
| Student | password | Sit assessments, see results and their wallet, manage consent, share skills with a link |
| Anyone | nothing | Check a shared credential at `/verify/<code>` |

Each school's data is kept in its own database. Everyone signs in at the same address; the email decides the school. Teachers only see a student's individual results with that student's consent. Every time Kanavoogle opens a student's record, the student sees it in their access log.

## Who holds which key

The three groups the system serves (students, schools, local businesses) each use public-key cryptography in their own way, with Kanavoogle as the second signer on the blockchain.

| Group | Key | What it signs |
| --- | --- | --- |
| Students | An Ed25519 key pair per student, made with their first share link. The private half is encrypted with `APP_SECRET` | What they share: an employer's page checks the signature in the browser with the public key and shows its fingerprint |
| Schools | Fabric X.509 certificate, ECDSA P-256 (`SchoolMSP`) | Every coin issued or revoked. Wallet ID prefixes keep schools apart |
| Kanavoogle | Fabric X.509 certificate, ECDSA P-256 (`KanavoogleMSP`) | Co-signs every coin transaction, so no school can write alone |
| Local businesses | None needed | They verify: the student's signature, then the coins and result fingerprints on the blockchain |

The ledger holds wallet IDs and result fingerprints, never names. [docs/SECURITY.md](docs/SECURITY.md) covers the user groups, the privacy techniques we evaluated and why we chose these; [fabric/README.md](fabric/README.md) covers the network.

## Run it locally

Needs Node.js 22, pnpm and Docker.

```bash
pnpm install
cp mongodb/.env.example mongodb/.env   # set the passwords
cp .env.example .env.local             # use the same app password in MONGODB_URI
pnpm db:up
pnpm fabric:up
pnpm kanavoogle:add --email you@example.com --first Your --last Name
pnpm dev:full                          # open http://localhost:8443
```

Sign in with the temporary password it prints, then add a school on the **Schools** page.

## Sample school

`pnpm sample:school` adds a sample school with a class, a few weeks of results, coins on the ledger, AI questions waiting for review, and one assessment left to sit:

| Role | Email | Password |
| --- | --- | --- |
| Student | `student@sample.school` | `password123` |
| Teacher | `teacher@sample.school` | `password123` |
| Admin | `admin@sample.school` | `password123` |

Sample accounts skip 2FA and only work in sample mode (on in development; on a demo server run `sudo dsw sample-school`). [docs/DEMO.md](docs/DEMO.md) has a demo run sheet.

## AI

- **Generate questions** (Question Bank, or a template's missing rows). One agent writes each question from the school's approved questions. A second agent checks it, and a failed question gets one rewrite. New questions wait in **Needs review** until a teacher approves them.
- **Suggest marks and draft feedback** for written answers, once a school's admin turns it on in School Settings. Answers are sent without names, and nothing is saved until the teacher saves it.

Kanavoogle sets the Anthropic API key on the **System Status** page, and any school can use its own key instead (**School Settings → AI assistant**). Keys are stored encrypted and never shown again. `sudo dsw set-ai-key` (or `ANTHROPIC_API_KEY` locally) sets a fallback key on the server. Without a key the AI buttons are disabled, except in sample mode, where an offline demo runs the same steps and is labelled *Offline demo · not real AI*.

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev:full` | API and front end together |
| `pnpm dev` / `pnpm api` | Front end only / API only |
| `pnpm build` then `pnpm start` | Production build, served by the API (needs `APP_SECRET`) |
| `pnpm typecheck` | Type-check front end and server |
| `pnpm db:up` / `db:down` / `db:shell` / `db:logs` / `db:backup` / `db:indexes` | MongoDB |
| `pnpm kanavoogle:add` | Create a Kanavoogle account |
| `pnpm account:reset --email <email>` | New temporary password (and 2FA reset) for any account |
| `pnpm db:starter-items --school <web name>` | Load 28 starter questions into a school, ready to use |
| `pnpm sample:school` | Add the sample school |
| `pnpm fabric:up` / `fabric:down` / `fabric:status` / `fabric:clean` | Fabric network |
| `pnpm ledger:sync` | Write pending coins to the ledger now, for every school (the app also retries on its own) |
| `pnpm ledger:verify` | Check every school against the ledger (`--school`, `--probe`) |
| `pnpm test:isolation` | Prove schools can't see each other's data, 49 checks (needs MongoDB; creates and removes two test schools) |
| `pnpm ai:smoke` | Test the AI workflow with a scripted client (needs MongoDB) |
| `pnpm test:e2e` | Question review, shuffled options, coins, blockchain and a signed share link, 26 checks (needs MongoDB and Fabric; creates and removes a test school) |
| `pnpm test:report` | Run all four test suites and save a dated report in `test-results/` |
| `pnpm ai:check` | Check the real AI works with your key, and why not |

On an installed server, `sudo dsw test` runs the same four suites and saves the report in your home folder (`~/dsw-test-results/`). The `pnpm` test commands also work there from `/opt/dsw`: they run inside the app container.
