// pnpm test:isolation: proves schools can't see each other's data. It creates two throwaway
// schools through the real API (Kanavoogle, admins, teachers, students, a released result in
// each), checks every role against the other school, then deletes everything it made.
// The release gate for multi-school installs: it must print "All checks passed".
import "./load-env";
import { createHmac, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";

process.env.LEDGER_SYNC = "off";
process.env.SAMPLE_SCHOOL = "off";

const { default: express } = await import("express");
const { connectToDatabase, disconnectFromDatabase } = await import("../db/connect");
const { AccountEmailModel, ClassGroupModel, SchoolRegistryModel, UserModel } = await import("../db/models");
const { dropTenantData, platformTenant, schoolTenant, withTenant } = await import("../db/tenant");
const { apiErrorHandler, apiRouter } = await import("../api/router");
const { base32Decode } = await import("../security/totp");
const { createKanavoogleUser } = await import("../platform/accounts");

if (process.env.NODE_ENV === "production" && !process.argv.includes("--i-understand")) {
  console.error("This test creates and deletes two schools. Run it on a test server, or add --i-understand.");
  process.exit(1);
}

let failures = 0;
function check(ok: unknown, label: string) {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
  if (!ok) failures += 1;
}

function totp(secret: string, at = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

let base = "";
class Client {
  cookie = "";
  school = "";
  constructor(readonly label: string) {}
  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { Accept: "application/json", "X-Requested-With": "dsw", ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (this.cookie) h.Cookie = this.cookie;
    if (this.school) h["X-School"] = this.school;
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0].endsWith("=") ? "" : setCookie.split(";")[0];
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  }
  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.raw(method, path, body);
    if (r.status >= 400) throw new Error(`${this.label}: ${method} ${path} → ${r.status} ${r.json?.message ?? ""}`);
    return r.json as T;
  }
}

/** Signs in with a temporary password, chooses a new one, and (for staff) turns on 2FA. */
async function signIn(label: string, email: string, password: string, staff: boolean): Promise<Client> {
  const c = new Client(label);
  await c.call("POST", "/auth/login", { email, password });
  const me = (await c.call("GET", "/auth/me")).user;
  if (me.mustChangePassword) await c.call("POST", "/auth/password", { currentPassword: password, newPassword: `${password}-new-${randomBytes(3).toString("hex")}` });
  if (staff) {
    const { secret } = await c.call("POST", "/auth/2fa/setup");
    await c.call("POST", "/auth/2fa/enable", { code: totp(secret) });
  }
  return c;
}

const run = randomBytes(3).toString("hex");
const letters = () => Array.from(randomBytes(4), (b) => String.fromCharCode(65 + (b % 26))).join("");

type Built = {
  slug: string;
  name: string;
  admin: Client;
  teacher: Client;
  student: Client;
  teacherEmail: string;
  studentEmail: string;
  studentWallet: string;
  classId: string;
  joinCode: string;
  itemId: string;
  templateId: string;
  attemptId: string;
  linkCode: string;
};

async function buildSchool(k: Client, tag: string): Promise<Built> {
  const slug = `iso${tag.toLowerCase()}${run}`;
  const name = `Isolation ${tag} ${run}`;
  const created = await k.call("POST", "/platform/schools", {
    name,
    slug,
    walletPrefix: letters(),
    admin: { firstName: "Admin", lastName: tag, email: `admin-${tag.toLowerCase()}-${run}@isolation.test` },
  });
  const admin = await signIn(`${tag} admin`, created.admin.email, created.admin.temporaryPassword, true);

  const teacherEmail = `teacher-${tag.toLowerCase()}-${run}@isolation.test`;
  const studentEmail = `student-${tag.toLowerCase()}-${run}@isolation.test`;
  const t = await admin.call("POST", "/admin/users", { email: teacherEmail, firstName: "Teacher", lastName: tag, role: "teacher" });
  const s = await admin.call("POST", "/admin/users", { email: studentEmail, firstName: "Student", lastName: tag, role: "student", yearLevel: 9 });
  const teacher = await signIn(`${tag} teacher`, teacherEmail, t.temporaryPassword, true);
  const student = await signIn(`${tag} student`, studentEmail, s.temporaryPassword, false);
  const teacherId = (await teacher.call("GET", "/auth/me")).user.id;
  const studentMe = (await student.call("GET", "/auth/me")).user;

  const classId = (await admin.call("POST", "/admin/classes", { name: `Class ${tag}`, subject: `Subject ${tag}`, yearLevel: 9, term: 1, teacherIds: [teacherId], studentIds: [studentMe.id] })).id;
  const joinCode = (await teacher.call("POST", `/classes/${classId}/join-code`, { enabled: true })).joinCode;

  const itemId = (await teacher.call("POST", "/teaching/items", {
    subject: `Subject ${tag}`,
    skill: "research",
    complexity: 1,
    type: "multiple_choice",
    prompt: `Which source is most reliable for school ${tag}? (${run})`,
    options: [{ text: "A peer-reviewed study" }, { text: "An anonymous post" }],
    answer: { correctOption: "A" },
    points: 1,
  })).id;
  await teacher.call("POST", `/teaching/items/${itemId}/review`, { decision: "approve" });
  const templateId = (await teacher.call("POST", "/teaching/templates", {
    title: `Template ${tag}`,
    subject: `Subject ${tag}`,
    yearLevels: { min: 9, max: 10 },
    skills: ["research"],
    difficulty: "foundation",
    durationMinutes: 10,
    blueprint: [{ skill: "research", complexity: 1, count: 1 }],
  })).id;
  await teacher.call("POST", `/teaching/templates/${templateId}/status`, { status: "published" });
  await teacher.call("PUT", `/teaching/templates/${templateId}/assignments/${classId}`, { dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10) });

  const { attemptId } = await student.call("POST", `/me/assessments/${templateId}/start`);
  const paper = await student.call("GET", `/me/attempts/${attemptId}`);
  for (const q of paper.questions) await student.call("PUT", `/me/attempts/${attemptId}/responses`, { itemId: q.itemId, answer: "A" });
  await student.call("POST", `/me/attempts/${attemptId}/submit`);
  await teacher.call("POST", "/teaching/marking/release", { ids: [attemptId] });
  const linkCode = (await student.call("POST", "/me/verification-links", { skills: ["research"], expiresInDays: 7 })).code;

  return { slug, name, admin, teacher, student, teacherEmail, studentEmail, studentWallet: studentMe.walletId, classId, joinCode, itemId, templateId, attemptId, linkCode };
}

const emailsIn = (list: { email?: string }[]) => list.map((u) => u.email ?? "");

async function checkRolesStayInSchool(a: Built, b: Built) {
  console.log(`\n${a.name} cannot see ${b.name}`);
  const users = (await a.admin.call("GET", "/admin/users")).users;
  check(emailsIn(users).includes(a.studentEmail) && !emailsIn(users).includes(b.studentEmail) && !emailsIn(users).includes(b.teacherEmail), "admin's user list has only its own school");
  const classes = (await a.admin.call("GET", "/admin/classes")).classes ?? [];
  check(classes.length === 1 && classes[0].id === a.classId, "admin's class list has only its own class");
  const items = (await a.teacher.call("GET", "/teaching/items")).items;
  check(items.length > 0 && items.every((i: { id: string }) => i.id !== b.itemId), "teacher's question bank has no questions from the other school");
  const templates = (await a.teacher.call("GET", "/teaching/templates")).templates;
  check(templates.some((t: { id: string }) => t.id === a.templateId) && !templates.some((t: { id: string }) => t.id === b.templateId), "teacher's templates are only its own");
  const marking = (await a.teacher.call("GET", "/teaching/marking?status=released")).attempts ?? [];
  check(!marking.some((m: { id: string }) => m.id === b.attemptId), "teacher's marking list has no attempts from the other school");

  check((await a.teacher.raw("GET", `/teaching/templates/${b.templateId}`)).status === 404, "teacher gets 404 for the other school's template");
  check((await a.teacher.raw("GET", `/teaching/marking/${b.attemptId}`)).status === 404, "teacher gets 404 for the other school's attempt");
  check([403, 404].includes((await a.teacher.raw("GET", `/students/${b.studentWallet}/profile`)).status), "teacher can't open the other school's student");
  check([403, 404].includes((await a.admin.raw("GET", `/students/${b.studentWallet}/profile`)).status), "admin can't open the other school's student");
  check((await a.student.raw("GET", `/me/attempts/${b.attemptId}`)).status === 404, "student gets 404 for the other school's attempt");
  check((await a.admin.raw("PATCH", `/admin/users/${(await withTenant(schoolTenant(b), () => UserModel.findOne({ email: b.studentEmail }, { _id: 1 }).lean()))!._id}`, { status: "deactivated" })).status === 404, "admin can't change the other school's users");

  // An X-School header from anyone but Kanavoogle is ignored.
  a.admin.school = b.slug;
  const viaHeader = (await a.admin.call("GET", "/admin/users")).users;
  a.admin.school = "";
  check(emailsIn(viaHeader).includes(a.studentEmail) && !emailsIn(viaHeader).includes(b.studentEmail), "admin's X-School header for the other school is ignored");
  a.student.school = b.slug;
  const wallet = await a.student.call("GET", "/me/wallet");
  a.student.school = "";
  check(JSON.stringify(wallet).includes(a.studentWallet) && !JSON.stringify(wallet).includes(b.studentWallet), "student's X-School header is ignored");

  // A session cookie only works in the school it was issued for.
  const forged = new Client("forged");
  forged.cookie = a.student.cookie.replace(`=${a.slug}.`, `=${b.slug}.`);
  check(forged.cookie !== a.student.cookie && (await forged.raw("GET", "/auth/me")).status === 401, "a session cookie relabelled for the other school is rejected");

  check((await a.admin.raw("POST", "/admin/users", { email: b.teacherEmail, firstName: "Dup", lastName: "Email", role: "teacher" })).status === 409, "admin can't create an account with the other school's email");
  check((await a.admin.raw("POST", "/admin/users", { email: `k-${run}@x.test`, firstName: "Fake", lastName: "Kanavoogle", role: "kanavoogle" })).status === 400, "admin can't create a Kanavoogle account in a school");
}

async function main() {
  await connectToDatabase();
  const app = express();
  app.use(express.json());
  app.use("/api", apiRouter, apiErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const kEmail = `kanavoogle-${run}@isolation.test`;
  const kPassword = `Kanavoogle-${run}-password`;
  let a: Built | undefined;
  let b: Built | undefined;
  try {
    console.log("Queries outside a school");
    let threw = false;
    try {
      await UserModel.find({}).lean();
    } catch {
      threw = true;
    }
    check(threw, "a query with no school selected throws");
    threw = false;
    try {
      await withTenant(platformTenant(), () => ClassGroupModel.find({}).lean());
    } catch {
      threw = true;
    }
    check(threw, "school data can't be read from the platform database");

    await createKanavoogleUser({ email: kEmail, firstName: "Kim", lastName: `Test${run}`, password: kPassword });
    const k = await signIn("Kanavoogle", kEmail, kPassword, true);

    console.log("\nBuilding two schools through the API…");
    a = await buildSchool(k, "A");
    b = await buildSchool(k, "B");
    console.log("  done");

    await checkRolesStayInSchool(a, b);
    await checkRolesStayInSchool(b, a);

    console.log("\nKanavoogle");
    const noSchool = await k.raw("GET", "/admin/users");
    check(noSchool.status === 403, "can't use school pages without opening a school");
    k.school = a.slug;
    const aUsers = (await k.call("GET", "/admin/users")).users;
    k.school = b.slug;
    const bUsers = (await k.call("GET", "/admin/users")).users;
    check(emailsIn(aUsers).includes(a.studentEmail) && !emailsIn(aUsers).includes(b.studentEmail), "opening school A shows only A's people");
    check(emailsIn(bUsers).includes(b.studentEmail) && !emailsIn(bUsers).includes(a.studentEmail), "opening school B shows only B's people");
    k.school = a.slug;
    check((await k.raw("GET", `/students/${a.studentWallet}/profile`)).status === 200, "can open a student's record in an opened school");
    k.school = "";
    const log = (await a.student.call("GET", "/audit-logs")).logs ?? [];
    check(JSON.stringify(log).includes("Kanavoogle"), "the student's access log shows Kanavoogle looked at their record");
    const schools = (await k.call("GET", "/platform/schools")).schools.map((s: { slug: string }) => s.slug);
    check(schools.includes(a.slug) && schools.includes(b.slug), "the Schools page lists both schools");
    check((await a.admin.raw("GET", "/platform/schools")).status === 403, "a school admin can't use Kanavoogle's pages");

    console.log("\nCodes and share links");
    const lookup = await new Client("visitor").call("POST", "/signup/lookup", { code: b.joinCode });
    check(lookup.school === b.name, "the other school's class code is recognised as that school's");
    const joiner = new Client("joiner");
    await joiner.call("POST", "/signup", { code: b.joinCode, firstName: "New", lastName: "Joiner", email: `joiner-${run}@isolation.test`, password: "Joiner-password-123" });
    const bAfter = emailsIn((await b.admin.call("GET", "/admin/users")).users);
    const aAfter = emailsIn((await a.admin.call("GET", "/admin/users")).users);
    check(bAfter.includes(`joiner-${run}@isolation.test`) && !aAfter.includes(`joiner-${run}@isolation.test`), "signing up with B's code joins school B only");
    check((await new Client("dup").raw("POST", "/signup", { code: a.joinCode, firstName: "Dup", lastName: "Email", email: b.studentEmail, password: "Duplicate-password-1" })).status === 409, "signing up with another school's email is refused");
    const verifyA = await new Client("employer").call("GET", `/verify/${a.linkCode}`);
    const verifyB = await new Client("employer").call("GET", `/verify/${b.linkCode}`);
    check(verifyA.credential.school === a.name && verifyA.credential.id === a.studentWallet, "school A's share link shows school A's student");
    check(verifyB.credential.school === b.name && verifyB.credential.id === b.studentWallet, "school B's share link shows school B's student");

    console.log("\nSuspending a school");
    await k.call("PATCH", `/platform/schools/${b.slug}`, { status: "suspended" });
    check((await b.admin.raw("GET", "/auth/me")).status === 401, "suspending signs the school's users out");
    check((await new Client("b").raw("POST", "/auth/login", { email: `joiner-${run}@isolation.test`, password: "Joiner-password-123" })).status === 403, "suspended school's users can't sign in");
    check((await a.admin.raw("GET", "/auth/me")).status === 200, "other schools carry on as normal");
    await k.call("PATCH", `/platform/schools/${b.slug}`, { status: "active" });
  } finally {
    server.close();
    for (const built of [a, b]) {
      if (!built) continue;
      await dropTenantData(schoolTenant(built)).catch((error) => console.warn(`Couldn't remove ${built.slug}: ${error.message}`));
    }
    await withTenant(platformTenant(), async () => {
      await SchoolRegistryModel.deleteMany({ slug: { $in: [`isoa${run}`, `isob${run}`] } });
      await AccountEmailModel.deleteMany({ email: { $regex: `${run}@isolation\\.test$` } });
      await UserModel.deleteMany({ email: kEmail });
    });
    await disconnectFromDatabase();
  }
  console.log(failures ? `\n${failures} check(s) failed. Do not run multiple schools on this version.\n` : "\nAll checks passed.\n");
  process.exitCode = failures ? 1 : 0;
}

main().catch(async (error) => {
  console.error(error);
  process.exitCode = 1;
});
