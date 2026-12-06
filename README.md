# Digital Skills Wallet

Students sit assessments that measure seven core skills. Successful results become skill coins in a wallet the student owns and can share. Teachers build assessments, mark them and see results. 
Built for Kanavoogle (IFQ711, Team 01C): *Agentic AI enabled Authentic Assessments Design and Verification using Digital Skills Wallet*.

- `src/`: React front end (Vite, React 19, Tailwind v4)
- `server/`: Express API, MongoDB models, Fabric client, scripts ([server/README.md](server/README.md))
- `mongodb/`: self-hosted MongoDB ([mongodb/README.md](mongodb/README.md))
- `fabric/`: Hyperledger Fabric network that records the skill coins ([fabric/README.md](fabric/README.md))
- `deploy/`: production Docker setup with HTTPS and backups ([deploy/README.md](deploy/README.md))

## Roles

| Role | Signs in with | Can |
| --- | --- | --- |
| Administrator | password + 2FA | Set up the school, manage accounts and classes, see all results, coins, the ledger and the audit log |
| Teacher | password + 2FA | Approve questions, build and assign assessments, mark and release results, see their classes |
| Student | password | Sit assessments, see results and their wallet, manage consent, share skills with a link |
| Anyone | nothing | Check a shared credential at `/verify/<code>` |

Teachers only see a student's individual results with that student's consent.

## Run it locally

Needs Node.js 22, pnpm and Docker.

```bash
pnpm install
cp mongodb/.env.example mongodb/.env   # set the passwords
cp .env.example .env.local             # use the same app password in MONGODB_URI
pnpm db:up
pnpm fabric:up
pnpm dev:full                          # open http://localhost:8443
```

With no administrator yet, the API prints a one-time setup code in its log. Open the app and choose **Set up your school**, or run `pnpm admin:create --email ... --first ... --last ...`.

## Sample school

On an empty test database, `pnpm sample:school` creates a school with a class, a few weeks of results, coins on the ledger, AI questions waiting for review, and one assessment left to sit. Sign in with:

| Role | Email | Password |
| --- | --- | --- |
| Student | `student@sample.school` | `password123` |
| Teacher | `teacher@sample.school` | `password123` |
| Admin | `admin@sample.school` | `password123` |

Sample accounts skip 2FA and only work in sample mode (on in development; on a server set `SAMPLE_SCHOOL=on`). [docs/DEMO.md](docs/DEMO.md) has a demo run sheet.

## AI

- **Generate questions** (Question Bank, or a template's missing rows). One agent writes each question from the school's approved questions. A second agent checks it, and a failed question gets one rewrite. New questions wait in **Needs review** until a teacher approves them.
- **Suggest marks and draft feedback** for written answers, once an admin turns it on in School Settings. Answers are sent without names, and nothing is saved until the teacher saves it.

Set `ANTHROPIC_API_KEY` on the server to use Claude. Without a key the AI buttons are disabled, except in sample mode, where an offline demo runs the same steps and is labelled *Offline demo · not real AI*.

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev:full` | API and front end together |
| `pnpm dev` / `pnpm api` | Front end only / API only |
| `pnpm build` then `pnpm start` | Production build, served by the API (needs `APP_SECRET`) |
| `pnpm typecheck` | Type-check front end and server |
| `pnpm db:up` / `db:down` / `db:shell` / `db:logs` / `db:backup` / `db:indexes` | MongoDB |
| `pnpm db:starter-items` | Load 28 starter questions for teachers to approve |
| `pnpm admin:create` | Create an admin (`--reset-password` to reset one) |
| `pnpm sample:school` | Build the sample school |
| `pnpm fabric:up` / `fabric:down` / `fabric:status` / `fabric:clean` | Fabric network |
| `pnpm ledger:sync` | Write pending coins to the ledger now (the app also retries on its own) |
| `pnpm ledger:verify` | Check the ledger against the database (`--probe` also checks Kanavoogle can't issue coins) |
| `pnpm ai:smoke` | Test the AI workflow with a scripted client (needs MongoDB) |
