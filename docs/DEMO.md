# Demo run sheet

About 20 minutes, showing the sample school from the student, teacher, admin and employer side, then Kanavoogle's view across schools. Use a test machine, never a real school's server.

## Setup (10 minutes before)

Wipe the test database and ledger, then build the sample school:

```bash
git pull && pnpm install
docker compose -f mongodb/docker-compose.yml down -v && pnpm db:up
pnpm fabric:clean && pnpm fabric:up
pnpm sample:school
pnpm kanavoogle:add --email kanavoogle@demo.test --first Kim --last Demo
pnpm dev:full                # http://localhost:8443
```

To use real Claude instead of the offline demo, put `ANTHROPIC_API_KEY=...` in `.env.local` before running `pnpm sample:school`.

Every password is `password123`:

| Who | Email | Notes |
| --- | --- | --- |
| Admin, Alex Morgan | `admin@sample.school` | |
| Teacher, Sam Rivera | `teacher@sample.school` | Teaches *10 Thinking A* |
| Student, Mia Chen | `student@sample.school` | Has one assessment to sit live |
| Classmates | e.g. `noah@sample.school` | Noah hasn't given consent; Leo has no results yet |

The script also makes three past assessments with results, a current one most of the class has submitted, coins on the ledger, AI questions waiting for review, and a verification link for Mia (printed at the end, with the class code).

Open three browser sessions (cookies are shared per profile) and use the **Try the sample school** buttons:

| Window | Browser | Button |
| --- | --- | --- |
| Student | Chrome | *Student · Mia Chen* |
| Teacher | Chrome Incognito | *Teacher · Sam Rivera* |
| Admin | Edge or Firefox | *Admin · Alex Morgan* |

## Run

**Student (5 min)**

1. **Dashboard**: her strongest skill and what to work on, against the four levels. She missed one assessment, so Collaboration and Adaptability show *Not assessed yet*, not a low score.
2. **My Assessments → Term Check-in → Start**: answer a few questions, flag one, point out the autosave and timer, then **Submit**.
3. **Results**: pick an earlier result. Skills against the class, each question, teacher feedback.
4. **Skills Wallet**: each question earns 10 coins per complexity level (a level 5 question is worth 50), totalled per skill and recorded on the ledger. The result page shows the coins for each answer.
5. **Sharing & Privacy**: her teacher is **Allowed**. Links for employers show only the skills she picks.

**Teacher (8 min)**

6. **Class Results**: the title states the finding. Heatmap of every student and skill.
7. Open **Mia**, then **Noah**. Noah hasn't consented, so it's refused and logged where he can see it.
8. **Question Bank → Needs review**: AI questions with their review notes. **Approve** one. Nothing reaches students until a teacher approves it.
9. **✦ Generate with AI**: a skill or two, a topic (e.g. *Planning the school fete*), 3 questions. Watch the steps: search, similarity check, draft, review, rewrite. Choose **Run in background** and the page shows the job's progress, then **Review** when it's done.
10. **Marking & Release → Mia's paper**: **✦ Suggest marks**, change one mark, **✦ Draft feedback**, edit it, then **Save and release**. The AI never sees her name.
11. Optional: on a template with missing questions, **✦ Draft the missing questions**.

12. Refresh Mia's window: the new result and coins are there, and Collaboration and Adaptability now have their first result.

**Admin (5 min)**

13. **Overview**: marking waiting, unsynced coins, audit log check.
14. **Users** and **Classes**: create accounts, import a list, or share sign-up codes.
15. **School Settings → AI assistant**: whose Anthropic key to use (Kanavoogle's or the school's own), and the switch that allows AI marking help.
16. **Skill Coins**: Mia's new coins with their block numbers. Revoking adds an entry; the original stays.
17. **Blockchain Check**: Mia's coins on the blockchain match the school's records, and each result is unchanged since its coins were recorded. **Check every student** does the whole school.
18. **Audit Log**: the refused view of Noah, and every AI request.

**Employer (1 min)**

19. Open Mia's verification link in a private window. Only her chosen skills, checked live against the ledger, and signed with Mia's own wallet key: the browser checks the signature, and **Signature details** shows the key's fingerprint and exactly what was signed.

Optional: open `http://localhost:8443/join/<class code>` in a private window, sign up a student, and show them in Class Results.

**Kanavoogle (3 min)**

20. Sign in as `kanavoogle@demo.test` with the temporary password from setup (set up 2FA). **Schools** lists every school on the system.
21. **Add a school**: the new school gets its own database and its own wallet prefix; copy the details for its administrator.
22. **Open school** on the sample school: a banner shows Kanavoogle is inside it. Open Mia's record, then show her access log: Kanavoogle's visit is there.
23. **Blockchain check**: every school's coins and results compared with Kanavoogle's own copy of the ledger. **System status**: everything in plain words.

## Common questions

- **Does the AI mark students?** No. It suggests; the teacher decides and saves. Multiple choice is marked without AI.
- **Can a bad AI question reach students?** No. A second agent reviews each one, failures stay as drafts, and a teacher approves every AI question. Questions teachers write themselves can be used straight away.
- **What does the AI see?** The request and approved example questions. For marking: the question, guide and answer text, with no name or ID, and only if the admin turned it on.
- **Can the school change results later?** The ledger holds each result's hash, so the Blockchain Check page, `pnpm ledger:verify` and the employer's link would all show the change.
- **Why Fabric, not Ethereum?** Only known organisations take part, no fees, nothing public. Student data stays off the ledger.
- **Is it hosted?** No. It runs on the school's server. The only outside service is the AI provider, when a key is set.
- **Is the history real?** The past assessments were sat, marked and released through the app, then back-dated so the charts have history.

## Reset

```bash
docker compose -f mongodb/docker-compose.yml down -v && pnpm db:up
pnpm fabric:clean && pnpm fabric:up
pnpm sample:school
```

`pnpm sample:school` won't run if the sample school already exists.

For a group on their own devices, use a separate demo server: run `sudo dsw sample-school` there (see `deploy/README.md`) and put the class code on screen.
