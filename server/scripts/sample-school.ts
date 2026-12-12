// pnpm sample:school: adds a sample school ("riverside") and fills it through the app's own
// API. The only shortcut is back-dating the first three assessments so the trend charts
// have history. Sample accounts need SAMPLE_SCHOOL=on.
import "./load-env";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import { Types } from "mongoose";

process.env.LEDGER_SYNC = "off"; // we sync once at the end, after dating the history
process.env.SAMPLE_SCHOOL = "on"; // sample accounts skip 2FA

const { default: express } = await import("express");
const { connectToDatabase, disconnectFromDatabase } = await import("../db/connect");
const { AchievementModel, AssessmentAttemptModel, SchoolRegistryModel, UserModel, WalletEventModel } = await import("../db/models");
const { platformTenant, withTenant } = await import("../db/tenant");
const { createSchool } = await import("../platform/accounts");
const { apiErrorHandler, apiRouter } = await import("../api/router");
const { SAMPLE_PASSWORD } = await import("../api/signup");
type SchoolTenant = import("../db/tenant").SchoolTenant;
let sampleTenant: SchoolTenant;
const inSchool = <T>(fn: () => Promise<T>) => withTenant(sampleTenant, fn);
const { syncWalletEventsToLedger, closeLedgerConnections, describeLedgerError } = await import("../ledger");

const { values } = parseArgs({
  options: {
    school: { type: "string", default: "Riverside High School (Sample)" },
    url: { type: "string", default: process.env.SAMPLE_URL ?? "http://localhost:8443" },
    "i-understand": { type: "boolean", default: false },
  },
});

let seed = 20261108;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

let base = "";
class Session {
  cookie = "";
  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", "X-Requested-With": "dsw" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0].endsWith("=") ? "" : setCookie.split(";")[0];
    const json = (await res.json().catch(() => null)) as { message?: string } | null;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${json?.message ?? ""}`);
    return json as T;
  }
}

const step = (text: string) => console.log(`  • ${text}`);
const password = () => SAMPLE_PASSWORD;
/** Marks a just-created account as a sample account (simple password, no 2FA). */
const markSample = (email: string) => inSchool(() => UserModel.updateOne({ email }, { $set: { sample: true, mustChangePassword: false } }));

const STUDENTS: { first: string; last: string; base: number; growth: number }[] = [
  { first: "Mia", last: "Chen", base: 0.62, growth: 0.08 }, // the student you sign in as
  { first: "Liam", last: "Walker", base: 0.85, growth: 0.02 },
  { first: "Ava", last: "Patel", base: 0.92, growth: 0.0 },
  { first: "Noah", last: "Nguyen", base: 0.45, growth: 0.1 }, // hasn't given consent
  { first: "Isla", last: "Thompson", base: 0.7, growth: 0.04 },
  { first: "Ethan", last: "Okafor", base: 0.55, growth: -0.05 },
  { first: "Zoe", last: "Martin", base: 0.78, growth: 0.05 },
  { first: "Lucas", last: "Brown", base: 0.35, growth: 0.06 },
  { first: "Grace", last: "Kim", base: 0.88, growth: 0.03 },
  { first: "Oliver", last: "Singh", base: 0.6, growth: 0.02 },
  { first: "Ruby", last: "Taylor", base: 0.5, growth: 0.07 },
];

const TEMPLATES = [
  { title: "Evidence and Sources", weeksAgo: 5, skills: ["analytical-thinking", "research", "critical-thinking"], rows: [["analytical-thinking", 1, 1], ["analytical-thinking", 2, 1], ["research", 1, 1], ["research", 2, 1], ["critical-thinking", 1, 1], ["critical-thinking", 2, 1]] },
  { title: "Ideas and Decisions", weeksAgo: 3, skills: ["creativity", "decision-making", "critical-thinking"], rows: [["creativity", 1, 1], ["creativity", 2, 1], ["creativity", 3, 1], ["decision-making", 1, 1], ["decision-making", 2, 1], ["critical-thinking", 3, 1]] },
  { title: "Working Together", weeksAgo: 1, skills: ["collaboration", "adaptability", "analytical-thinking"], rows: [["collaboration", 1, 1], ["collaboration", 2, 1], ["adaptability", 1, 1], ["adaptability", 2, 1], ["analytical-thinking", 3, 1]] },
  { title: "Term Check-in: All Seven Skills", weeksAgo: null, skills: ["analytical-thinking", "research", "critical-thinking", "creativity", "decision-making", "collaboration", "adaptability"], rows: [["analytical-thinking", 3, 1], ["research", 3, 1], ["critical-thinking", 3, 1], ["creativity", 3, 1], ["decision-making", 3, 1], ["collaboration", 3, 1], ["adaptability", 3, 1], ["research", 2, 1]] },
] as const;

const FEEDBACK = [
  "Clear reasoning. Next time, back up each point with evidence.",
  "Good ideas. Explain how you reached your answer, not just the answer.",
  "Strong work. Try a counter-argument before you decide.",
  "You're improving. Slow down and re-read each question.",
];

async function main() {
  await connectToDatabase();
  if (await withTenant(platformTenant(), () => SchoolRegistryModel.exists({ slug: "riverside" }))) {
    console.log("\nThe sample school is already on this server. Sign in with:");
    console.log("  student@sample.school, teacher@sample.school or admin@sample.school   (password: password123)");
    console.log("To build it again from scratch on a test machine, see docs/DEMO.md (\"Reset\").\n");
    return;
  }
  if (process.env.NODE_ENV === "production" && !values["i-understand"]) {
    console.error("\nNODE_ENV is production. The sample school belongs on a test installation.");
    console.error("If this really is a test server, re-run with --i-understand.\n");
    process.exitCode = 1;
    return;
  }

  const app = express();
  app.use(express.json());
  app.use("/api", apiRouter, apiErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  console.log(`\nBuilding the sample school "${values.school}"…`);

  const admin = new Session();
  const adminPassword = password();
  const created = await createSchool({
    name: values.school!,
    shortName: "Riverside",
    slug: "riverside",
    walletPrefix: "RHS",
    admin: { firstName: "Alex", lastName: "Morgan", email: "admin@sample.school" },
    adminPassword,
    sample: true,
  });
  sampleTenant = created.tenant;
  await admin.call("POST", "/auth/login", { email: "admin@sample.school", password: adminPassword });
  await admin.call("PUT", "/admin/school", { name: values.school, shortName: "Riverside", academicYear: new Date().getFullYear(), term: 4, walletPrefix: "RHS", timezone: "Australia/Brisbane", aiMarkingEnabled: true });
  const staffCode = (await admin.call("POST", "/admin/school/staff-code", { enabled: true })).staffCode as string;
  step("School and administrator (Alex Morgan)");

  const teacher = new Session();
  const teacherPassword = password();
  await teacher.call("POST", "/signup", { code: staffCode, firstName: "Sam", lastName: "Rivera", email: "teacher@sample.school", password: teacherPassword });
  await markSample("teacher@sample.school");
  const teacherId = (await teacher.call("GET", "/auth/me")).user.id as string;
  step("Teacher (Sam Rivera) signed up with the staff code");

  const classId = (await admin.call("POST", "/admin/classes", { name: "10 Thinking A", subject: "General Capabilities", yearLevel: 10, term: 4, teacherIds: [teacherId], studentIds: [] })).id as string;
  const classCode = (await teacher.call("POST", `/classes/${classId}/join-code`, { enabled: true })).joinCode as string;
  const students: { first: string; last: string; email: string; password: string; session: Session; base: number; growth: number }[] = [];
  for (const s of STUDENTS) {
    const session = new Session();
    const email = s.first === "Mia" ? "student@sample.school" : `${s.first.toLowerCase()}@sample.school`;
    const pw = password();
    await session.call("POST", "/signup", { code: classCode, firstName: s.first, lastName: s.last, email, password: pw, yearLevel: 10 });
    await markSample(email);
    students.push({ ...s, email, password: pw, session });
  }
  step(`${students.length} students signed up with class code ${classCode}`);

  const { execSync } = await import("node:child_process");
  // tsx directly, not pnpm: pnpm may try to reach the internet first, which a locked-down server can't.
  execSync("node_modules/.bin/tsx server/scripts/starter-items.ts --school riverside", { stdio: "ignore" });
  const answerKey = new Map<string, string>((await teacher.call("GET", "/teaching/items?status=approved")).items.map((i: any) => [i.id, i.answer.correctOption]));
  step(`${answerKey.size} starter questions loaded`);

  const now = Date.now();
  for (const [t, tpl] of TEMPLATES.entries()) {
    const templateId = (await teacher.call("POST", "/teaching/templates", {
      title: tpl.title,
      description: "Skills check-in through General Capabilities tasks.",
      subject: "General Capabilities",
      yearLevels: { min: 9, max: 11 },
      skills: tpl.skills,
      difficulty: "intermediate",
      durationMinutes: 30,
      blueprint: tpl.rows.map(([skill, complexity, count]) => ({ skill, complexity, count })),
    })).id as string;
    await teacher.call("POST", `/teaching/templates/${templateId}/status`, { status: "published" });
    const due = new Date(now + (tpl.weeksAgo === null ? 7 : -tpl.weeksAgo * 7 + 2) * 86_400_000).toISOString().slice(0, 10);
    await teacher.call("PUT", `/teaching/templates/${templateId}/assignments/${classId}`, { dueAt: due });

    const live = tpl.weeksAgo === null;
    for (const s of students) {
      if (live && s.first === "Mia") continue; // you sit this one live
      // Mia missed "Working Together", so her wallet shows two skills as "Not assessed yet" until she sits the check-in.
      if (tpl.title === "Working Together" && s.first === "Mia") continue;
      const ability = Math.min(0.97, Math.max(0.15, s.base + s.growth * t));
      const { attemptId } = await s.session.call("POST", `/me/assessments/${templateId}/start`);
      const paper = await s.session.call("GET", `/me/attempts/${attemptId}`);
      for (const q of paper.questions) {
        const correct = answerKey.get(q.itemId);
        const right = rand() < ability + (rand() - 0.5) * 0.2;
        const answer = q.type === "multiple_choice" ? (right ? correct : q.options.find((o: any) => o.key !== correct).key) : "I would compare the two options, look for evidence on each side, and check who benefits before deciding.";
        await s.session.call("PUT", `/me/attempts/${attemptId}/responses`, { itemId: q.itemId, answer });
      }
      await s.session.call("POST", `/me/attempts/${attemptId}/submit`);
      if (live) continue;
      const detail = await teacher.call("GET", `/teaching/marking/${attemptId}`);
      const marks: Record<string, number> = {};
      for (const q of detail.questions) if (q.type === "short_response") marks[q.itemId] = Math.max(0, Math.min(q.maxPoints, Math.round(ability * q.maxPoints + (rand() - 0.5))));
      await teacher.call("POST", `/teaching/marking/${attemptId}`, { marks, feedback: FEEDBACK[Math.floor(rand() * FEEDBACK.length)] });
    }
    if (live) {
      step(`"${tpl.title}" assigned (due in a week): most of the class has submitted, Mia hasn't started`);
      continue;
    }
    const ready = (await teacher.call("GET", "/teaching/marking")).attempts.filter((a: any) => a.status === "marked").map((a: any) => a.id);
    await teacher.call("POST", "/teaching/marking/release", { ids: ready });
    const released = new Date(now - tpl.weeksAgo * 7 * 86_400_000);
    await inSchool(async () => {
    const attempts = await AssessmentAttemptModel.find({ _id: { $in: ready } });
    for (const a of attempts) {
      const started = new Date(released.getTime() - 2 * 86_400_000 + Math.floor(rand() * 6 * 3_600_000));
      const submitted = new Date(started.getTime() + (16 + Math.floor(rand() * 12)) * 60_000);
      await AssessmentAttemptModel.updateOne(
        { _id: a._id },
        { $set: { startedAt: started, endsAt: new Date(started.getTime() + 30 * 60_000), lastSavedAt: submitted, submittedAt: submitted, markedAt: new Date(released.getTime() - 3_600_000), releasedAt: released } },
      );
    }
    // The coins and badges these results earned are dated with them, so the wallet's monthly chart has history.
    // (Straight to the collection: Mongoose won't let createdAt be changed.)
    await WalletEventModel.collection.updateMany({ sourceAttempt: { $in: ready.map((id: string) => new Types.ObjectId(id)) } }, { $set: { createdAt: released } });
    await AchievementModel.collection.updateMany({ evidence: { $in: ready.map((id: string) => new Types.ObjectId(id)) } }, { $set: { awardedAt: released } });
    });
    step(`"${tpl.title}": sat, marked and released ${tpl.weeksAgo} week${tpl.weeksAgo === 1 ? "" : "s"} ago`);
  }

  const mia = students[0].session;
  const teachers = (await mia.call("GET", "/me/consents")).teachers;
  await mia.call("POST", "/me/consents", { teacherId: teachers[0].id });
  const link = await mia.call("POST", "/me/verification-links", { label: "Part-time job application", skills: ["analytical-thinking", "research", "critical-thinking", "creativity"], includeAchievements: true, expiresInDays: 90 });
  step("Mia gave her teacher consent and created a verification link");

  const leoPassword = password();
  await new Session().call("POST", "/signup", { code: classCode, firstName: "Leo", lastName: "Rossi", email: "leo@sample.school", password: leoPassword, yearLevel: 10 });
  await markSample("leo@sample.school");
  students.push({ first: "Leo", last: "Rossi", email: "leo@sample.school", password: leoPassword, session: new Session(), base: 0, growth: 0 });
  step("Leo Rossi joined late (no results yet)");

  const job = await teacher.call("POST", "/ai/item-jobs", { subject: "General Capabilities", skills: ["critical-thinking", "creativity"], complexities: [2, 3], count: 4, types: "mixed", yearLevel: 10, topic: "Everyday decisions at school" });
  let aiJob: any = null;
  for (let i = 0; i < 180; i++) {
    aiJob = await teacher.call("GET", `/ai/jobs/${job.jobId}`);
    if (aiJob.status !== "running" && aiJob.status !== "queued") break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const queuedCount = aiJob?.items?.filter((i: any) => i.status === "pending_review").length ?? 0;
  step(aiJob?.status === "succeeded" ? `AI (${aiJob.mode === "offline" ? "offline demo" : aiJob.model}) drafted and validated questions: ${queuedCount} waiting for the teacher's review` : `AI step skipped: ${aiJob?.error ?? "no result"}`);

  // A freshly started network can take a minute before both organisations can endorse.
  let ledgerNote = "";
  let committed = 0;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const report = await inSchool(() => syncWalletEventsToLedger());
      committed += report.committed + report.alreadyOnLedger;
      if (report.failed.length === 0) {
        ledgerNote = `${committed} coin transactions written to the blockchain`;
        break;
      }
      ledgerNote = `${committed} coin transactions on the blockchain, ${report.failed.length} still waiting (the app retries every 5 minutes): ${report.failed[0].error.slice(0, 120)}`;
    } catch (error) {
      ledgerNote = `Blockchain not reachable (${describeLedgerError(error)}). The app writes the coins once it's running (on a server: sudo dsw restart; locally: pnpm fabric:up).`;
    }
    if (attempt < 6) await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  step(ledgerNote);
  server.close();

  const url = values.url!.replace(/\/$/, "");
  console.log(`\n${"─".repeat(72)}`);
  console.log(`SAMPLE SCHOOL ready: ${values.school}`);
  console.log(`Open ${url} and use the one-click buttons, or sign in with:`);
  console.log(`  Student   student@sample.school   (Mia Chen: has an assessment to sit live)`);
  console.log(`  Teacher   teacher@sample.school   (Sam Rivera)`);
  console.log(`  Admin     admin@sample.school     (Alex Morgan)`);
  console.log(`  Password for every sample account: ${SAMPLE_PASSWORD}   (no 2FA)`);
  console.log(`  Classmates: <first name>@sample.school, e.g. noah@sample.school`);
  console.log(`\nClass code ${classCode} · staff code ${staffCode} · Mia's verification link: ${url}/verify/${link.code}`);
  console.log(`${"─".repeat(72)}\n`);
}

main()
  .catch((error) => {
    console.error("\nDemo setup failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeLedgerConnections().catch(() => undefined);
    await disconnectFromDatabase();
  });
