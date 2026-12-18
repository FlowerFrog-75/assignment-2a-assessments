# Server

The Express API, the MongoDB models and the Fabric client. Nothing in `src/` may import from here: this folder uses database passwords and the school's signing key.

```
index.ts      Express server: headers, /api, the built app in production, shutdown
api/          Routes, one file per area
ai/           Question generator, marking suggestions, offline demo
auth/         Sessions, role checks, rate limits
platform/     Creating schools and Kanavoogle accounts, the ledger audit
assessment/   Paper drawing, marking, coins and achievements
db/           Connection, constants, Mongoose models
ledger/       Fabric Gateway client, MongoDB-to-ledger sync, block reader
security/     Password hashing, 2FA, secret encryption
scripts/      Command-line tools
```

## Running it

```bash
pnpm api                                       # API on :4000, restarts on changes
pnpm dev:full                                  # API and Vite (Vite proxies /api)
pnpm build && NODE_ENV=production pnpm start   # one process serves the app and the API
```

Settings come from `.env.local`, then `.env` (see `.env.example`). None have a `VITE_` prefix, so the browser never sees them.

`GET /api/health` reports whether MongoDB and Fabric are reachable, and the AI mode.

## Schools and Kanavoogle (`db/tenant.ts`)

One install serves many schools. Each school has its own database (`<MONGODB_URI database>_school_<web name>`); Kanavoogle's accounts, the school list and the email index live in `<database>_platform`.

- Every model is tenant-scoped: it resolves the current tenant's database on each call, and **throws when no tenant is set**. Requests get one from `loadSession`. Scripts and background jobs use `withTenant(...)` or `forEachSchool(...)`.
- Emails are unique across the whole install (`accountemails`), so sign-in finds the school from the email. Join codes and share links are found by searching each school.
- The session cookie holds `<school or platform>.<token>`; a cookie relabelled for another school doesn't match any session there.
- Kanavoogle accounts exist only in the platform database. They reach `/api/platform/*`, and the admin routes of a school they open with the `X-School` header. The header is ignored for every other account, and on `/auth`, `/platform`, `/signup` and `/verify`. Their actions in a school are audit-logged with their name, and students see them in their access log.
- `pnpm test:isolation` creates two schools through the API and checks no role can reach the other school's data. Run it after any change to sessions, models or routes.

## Tests

| Command | What it checks |
| --- | --- |
| `pnpm test:isolation` | Schools can't see each other's data: 49 checks on two throwaway schools |
| `pnpm ai:smoke` | The AI question writer and marking helpers, with a scripted client (no API key) |
| `pnpm test:e2e` | Question review, shuffled options, complexity-based coins, the Blockchain Check and a signed share link (including a tamper test): 26 checks on a throwaway school. Needs Fabric running |
| `pnpm ledger:verify` | Every school's coins and result fingerprints against the blockchain (read-only) |
| `pnpm test:report` | All four, one after another, saved as a dated report in `test-results/` |

Run them from the project folder. In a development checkout they need `pnpm install`, a `.env.local` copied from `.env.example`, MongoDB (`pnpm db:up`) and Fabric (`pnpm fabric:up`). On an installed server, run them from `/opt/dsw` (they run inside the app container and use sudo), or run `sudo dsw test`, which needs no pnpm and saves the report in `~/dsw-test-results/`. The test schools are deleted afterwards; the end-to-end test's few coin records stay on the blockchain, which can't delete anything.

## Security

- Passwords use scrypt. Staff must also use a TOTP app; their secrets are encrypted with a key from `APP_SECRET`.
- Sign-up needs a class code (students) or a school's staff code (teachers). The first Kanavoogle account is created by the installer (`pnpm kanavoogle:add`); Kanavoogle creates each school and its first admin.
- Sessions: a random token in an `HttpOnly`, `SameSite=Strict` cookie. Only its SHA-256 is stored. Sessions last 12 hours.
- 5 wrong passwords or codes lock an account for 15 minutes. There are also per-account and per-IP rate limits.
- Every change needs the `X-Requested-With: dsw` header (CSRF).
- Every route checks the role. Teachers see their own classes, and individual results only with consent. Every view of a student's data and every change goes into a hash-chained audit log.
- Sample accounts (`pnpm sample:school`) skip 2FA and only work while `SAMPLE_SCHOOL=on` (on by default outside production).

## Routes

All under `/api`. Responses are JSON, errors are `{ "error", "message" }`.

| Area | Routes | Who |
| --- | --- | --- |
| Health | `GET /health` | anyone |
| Sign-up | `GET /signup/status`, `POST /signup/lookup`, `POST /signup`, `POST /me/classes/join` | anyone / student |
| Join codes | `POST /classes/:id/join-code`, `POST /admin/school/staff-code` | staff |
| Sign-in | `POST /auth/login`, `/auth/2fa/verify`, `/auth/logout`, `/auth/password`, `/auth/2fa/setup`, `/auth/2fa/enable`; `GET /auth/me` | anyone / signed in |
| Verification | `GET /verify/:code` | anyone |
| Student | `GET /me/dashboard`, `/me/wallet`, `/me/results/latest`, `/me/assessments`; `POST /me/assessments/:id/start`; `GET /me/attempts/:id`; `PUT /me/attempts/:id/responses`; `POST /me/attempts/:id/submit`; consents and verification links under `/me/` | student |
| Results | `GET /classes/current/results`, `GET /students/:walletId/profile`, `POST /students/:walletId/notes` | teacher, admin |
| Question bank | `GET/POST /teaching/items`, `PUT /teaching/items/:id`, `POST /teaching/items/:id/review`, `POST /teaching/items/:id/retire` | teacher, admin |
| Templates | `GET/POST /teaching/templates`, `GET/PUT/DELETE /teaching/templates/:id`, `GET /teaching/templates/:id/preview`, `POST /teaching/templates/:id/status`, `POST /teaching/templates/:id/duplicate`, `PUT/DELETE /teaching/templates/:id/assignments/:classId` | teacher, admin |
| Marking | `GET /teaching/marking`, `GET/POST /teaching/marking/:id`, `POST /teaching/marking/release` | teacher, admin |
| AI | `GET /ai/status`; `POST /ai/item-jobs`, `POST /ai/templates/:id/fill` (both `202 { jobId }`); `GET /ai/jobs?limit=`, `GET /ai/jobs/:id`; `POST /teaching/marking/:id/ai-suggest`, `POST /teaching/marking/:id/ai-feedback` | teacher, admin |
| Audit log | `GET /audit-logs` | everyone, filtered by role |
| Admin | `/admin/overview`, `/admin/school`, `/admin/users`, `/admin/classes`, `/admin/wallet-events`, `POST /admin/ledger/sync` | admin |
| Ledger | `GET /ledger/overview?wallet=` | admin |
| Kanavoogle | `GET/POST /platform/schools`, `PATCH /platform/schools/:slug`, `POST /platform/schools/:slug/reset-account`; `GET/POST /platform/team`, `PATCH /platform/team/:id`, `POST /platform/team/:id/reset`; `GET /platform/status`, `GET /platform/ledger` | Kanavoogle |

Kanavoogle can also use every admin and teacher route of a school it has opened (`X-School`).

## Assessments

1. Teachers write questions (or load the starter set); these are approved when saved. AI-generated questions wait for a teacher to approve them. Only approved questions go on papers.
2. A template's blueprint sets how many questions to draw per skill and complexity. It can only be published if the bank has enough.
3. Each paper is drawn with a stored random seed, so it can always be rebuilt. Answers autosave and the server enforces the timer.
4. Multiple choice is marked automatically. Teachers mark written answers.
5. On release the student earns coins for each question: 10 × its complexity (level 1 = 10, level 5 = 50), scaled by the share of its marks they got (`questionCoins` in `assessment/engine.ts`). Coins are totalled per skill and written to Fabric in the background with the result's SHA-256. Percent and grade still come from marks.

## AI (`ai/`)

The key is the school's own if it chose one in School Settings, otherwise Kanavoogle's (saved on System Status, or `ANTHROPIC_API_KEY` on the server); keys are encrypted with `APP_SECRET` (`ai/provider.ts`). The mode is **claude** when there is a key, **offline** when `AI_OFFLINE_DEMO=on` or in sample mode without a key, and **off** otherwise. Offline output is labelled *Offline demo · not real AI*.

**Question generator** (`item-agent.ts`). Runs as a background job; the page polls `GET /ai/jobs/:id` and shows each step.

1. The author agent uses three tools: `search_item_bank` (approved questions as examples), `check_similarity` (avoid near-duplicates) and `submit_item` (checked on the server; errors go back to the agent).
2. A separate validator call sees only the finished questions. It checks the answer key, that there's one best answer, the skill, the complexity and the reading level.
3. Failed questions get one rewrite and are checked again.
4. Passing questions are saved as `pending_review`, failing ones as `draft`. A teacher approves every AI question before it can be used. Editing one that isn't approved yet keeps it waiting.

**Marking** (`marking-agent.ts`): suggested marks with reasons, and a feedback draft. Only when an admin has turned on AI marking. The AI gets the question, guide, model answer and answer text, never a name or ID. Nothing is saved until the teacher saves it.

Limits: one running job per teacher (a job older than 30 minutes counts as timed out), `AI_DAILY_JOBS` per day (20), `AI_MAX_ITEMS_PER_JOB` (10), and a rate limit on marking suggestions. Jobs still running when the server stops or restarts are marked failed. Every AI action is audit-logged.

`pnpm ai:smoke` runs the whole workflow against a scripted client and a real MongoDB, without an API key. `pnpm ai:check` sends two small real requests with your key and prints the reason if they fail.

## Collections

The seven skills are defined once in `db/constants.ts`.

| Collection | Holds | Rules |
| --- | --- | --- |
| `users` | Students, teachers, admins | Unique email and wallet ID. Password hash, 2FA secret and the private half of a student's wallet key (Ed25519, encrypted with `APP_SECRET`) never returned |
| `school` | Name, year, term, wallet prefix, AI marking switch | One document per school database |
| `sessions` | Signed-in sessions (token hash) | Expire automatically |
| `classes` | Teaching groups | At least one teacher |
| `assessmenttemplates` | Assessments, blueprints, class assignments | A published template needs a blueprint |
| `assessmentitems` | Question bank | Staff-written questions are approved on save; AI questions need a teacher's approval. Answer keys hidden by default |
| `assessmentattempts` | A student's sitting and result | One open attempt per student per template |
| `walletevents` | Coins issued and revoked, with ledger status | Append-only. No double issuing |
| `achievements` | Badges | One of each per student |
| `verificationlinks` | Shared links showing chosen skills | Only the code's hash is stored |
| `consents` | Student permission for a teacher | Revoking keeps the record |
| `teachernotes` | Notes on a student | |
| `auditlogs` | Sign-ins, data access, admin actions | Append-only and hash-chained |
| `aijobs` | AI generation jobs and their steps | |

The platform database holds `schools` (web name, name, wallet prefix, paused or not), `accountemails` (email → school), and Kanavoogle's `users`, `sessions` and `auditlogs`.

MongoDB is the app's database; Fabric is the tamper-proof record of coins. The append-only rules stop app bugs, not someone with direct database access, which is why the audit log is hash-chained and coins also go to the ledger.

In production run `pnpm db:indexes` on deploy (the server also checks indexes at start-up).
