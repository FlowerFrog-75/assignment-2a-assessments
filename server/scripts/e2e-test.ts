// End-to-end test: one school's whole journey through the real API, the blockchain and a
// signed share link. It builds a throwaway school (Kanavoogle, admin, teacher, two students),
// runs every step and deletes the school at the end. Needs MongoDB and the blockchain running.
// The coin records it writes stay on the blockchain (nothing can be deleted from a blockchain);
// they belong to wallet IDs of a school that no longer exists.
//   Dev machine: pnpm test:e2e      Server: sudo dsw test
import "./load-env";
import { createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Types } from "mongoose";

process.env.LEDGER_SYNC = "off"; // the test sends coins to the blockchain itself, so it can wait for them
process.env.SAMPLE_SCHOOL = "off";

const { default: express } = await import("express");
const { connectToDatabase, disconnectFromDatabase } = await import("../db/connect");
const { AccountEmailModel, SchoolRegistryModel, UserModel } = await import("../db/models");
const { dropTenantData, platformTenant, schoolTenant, withTenant } = await import("../db/tenant");
const { apiErrorHandler, apiRouter } = await import("../api/router");
const { base32Decode } = await import("../security/totp");
const { createKanavoogleUser } = await import("../platform/accounts");
const { generateItems } = await import("../ai/item-agent");
const { syncWalletEventsToLedger, closeLedgerConnections, describeLedgerError } = await import("../ledger");

if (process.env.NODE_ENV === "production" && !process.argv.includes("--i-understand")) {
  console.error("This test creates and deletes a school, and leaves a few test coin records on the blockchain. Run it on a test server, or add --i-understand.");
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
  constructor(readonly label: string) {}
  async raw(method: string, path: string, body?: unknown) {
    const h: Record<string, string> = { Accept: "application/json", "X-Requested-With": "dsw" };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (this.cookie) h.Cookie = this.cookie;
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
const slug = `e2e${run}`;
const name = `End-to-end test ${run}`;
const tenant = schoolTenant({ slug, name });
const email = (who: string) => `${who}-${run}@e2e.test`;
const SUBJECT = "General Capabilities";

type Option = { key: string; text: string };
type Question = { itemId: string; type: string; options: Option[] };
type Item = { id: string; status: string; source: string; type: string; prompt: string; options: Option[]; answer: { correctOption?: string; modelAnswer?: string } };

const mcQuestion = (skill: string, complexity: number, prompt: string) => ({
  subject: SUBJECT,
  skill,
  complexity,
  type: "multiple_choice",
  prompt: `${prompt} (${run})`,
  options: [{ text: "Check the original source" }, { text: "Trust the first answer you read" }, { text: "Ask a friend to guess" }, { text: "Pick the longest answer" }],
  answer: { correctOption: "A" },
  points: 1,
});

async function main() {
  await connectToDatabase();
  const app = express();
  app.use(express.json());
  app.use("/api", apiRouter, apiErrorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const kEmail = email("kanavoogle");

  try {
    console.log("Setting up a throwaway school through the API…");
    await createKanavoogleUser({ email: kEmail, firstName: "Kim", lastName: `Test${run}`, password: `Kanavoogle-${run}-password` });
    const k = await signIn("Kanavoogle", kEmail, `Kanavoogle-${run}-password`, true);
    const walletPrefix = Array.from(randomBytes(4), (b) => String.fromCharCode(65 + (b % 26))).join("");
    const created = await k.call("POST", "/platform/schools", { name, slug, walletPrefix, admin: { firstName: "Admin", lastName: "Test", email: email("admin") } });
    const admin = await signIn("admin", created.admin.email, created.admin.temporaryPassword, true);
    const t = await admin.call("POST", "/admin/users", { email: email("teacher"), firstName: "Teacher", lastName: "Test", role: "teacher" });
    const teacher = await signIn("teacher", email("teacher"), t.temporaryPassword, true);
    const teacherId = (await teacher.call("GET", "/auth/me")).user.id;
    const classId = (await admin.call("POST", "/admin/classes", { name: "10 Test", subject: SUBJECT, yearLevel: 10, term: 4, teacherIds: [teacherId], studentIds: [] })).id;
    const joinCode = (await teacher.call("POST", `/classes/${classId}/join-code`, { enabled: true })).joinCode;
    const signUp = async (first: string, who: string) => {
      const c = new Client(who);
      await c.call("POST", "/signup", { code: joinCode, firstName: first, lastName: "Test", email: email(who), password: `Student-${run}-password`, yearLevel: 10 });
      return c;
    };
    const student = await signUp("Sam", "student1");
    const classmate = await signUp("Alex", "student2");
    const studentMe = (await student.call("GET", "/auth/me")).user;
    console.log(`  school "${name}", a teacher and two students who joined with class code ${joinCode}`);

    console.log("\nQuestions");
    const created1 = await teacher.call<Item>("POST", "/teaching/items", mcQuestion("research", 1, "Which is the best way to check a fact for a report?"));
    check(created1.status === "approved", `a teacher's new question is approved straight away (${created1.status})`);
    const noGuide = await teacher.raw("POST", "/teaching/items", { subject: SUBJECT, skill: "research", complexity: 2, type: "short_response", prompt: `Explain. (${run})`, points: 2, answer: {} });
    check(noGuide.status === 400, "a written question without a model answer or guide is refused");
    const approved = (await teacher.call<{ items: Item[] }>("GET", "/teaching/items?status=approved")).items;
    const mine = approved.find((i) => i.id === created1.id);
    check(mine, "it is in the Approved list, so papers can use it");
    const edited = await teacher.call<Item>("PUT", `/teaching/items/${created1.id}`, { ...mine, options: mine!.options.map((o) => ({ text: o.text })), prompt: `${mine!.prompt} (edited)` });
    check(edited.status === "approved", "editing it keeps it approved");
    // The AI question writer's offline stand-in, so the test needs no API key and costs nothing.
    await withTenant(tenant, () =>
      generateItems({
        request: { subject: SUBJECT, targets: [{ skill: "adaptability", complexity: 1, count: 2 }], types: "multiple_choice" },
        requestedBy: new Types.ObjectId(String(teacherId)),
        log: () => {},
        mode: "offline",
      }),
    );
    const pending = (await teacher.call<{ items: Item[] }>("GET", "/teaching/items?status=pending_review")).items;
    const aiItem = pending.find((i) => i.source === "ai");
    check(aiItem, `AI questions wait in Needs review (${pending.filter((i) => i.source === "ai").length})`);
    check(pending.length > 0 && pending.every((i) => i.source === "ai"), "only AI questions are waiting");
    const editedAi = await teacher.call<Item>("PUT", `/teaching/items/${aiItem!.id}`, { ...aiItem, options: aiItem!.options.map((o) => ({ text: o.text })) });
    check(editedAi.status === "pending_review", "editing an AI question doesn't approve it");

    // A paper of six multiple-choice questions and one written answer, assigned to the class.
    await teacher.call("POST", "/teaching/items", mcQuestion("research", 1, "Which source would you trust most?"));
    await teacher.call("POST", "/teaching/items", mcQuestion("research", 2, "A website has no author or date. What should you do?"));
    await teacher.call("POST", "/teaching/items", mcQuestion("research", 2, "How do you know a statistic is current?"));
    await teacher.call("POST", "/teaching/items", mcQuestion("critical-thinking", 3, "An advert quotes one happy customer. What is missing?"));
    await teacher.call("POST", "/teaching/items", mcQuestion("critical-thinking", 3, "Two articles disagree. What do you do first?"));
    await teacher.call("POST", "/teaching/items", {
      subject: SUBJECT,
      skill: "creativity",
      complexity: 2,
      type: "short_response",
      prompt: `Suggest two new uses for an empty shoebox. (${run})`,
      answer: { modelAnswer: "A seed tray and a phone stand.", rubric: "1 mark per sensible use." },
      points: 2,
    });
    const templateId = (await teacher.call("POST", "/teaching/templates", {
      title: `Test paper ${run}`,
      subject: SUBJECT,
      yearLevels: { min: 9, max: 10 },
      skills: ["research", "critical-thinking", "creativity"],
      difficulty: "foundation",
      durationMinutes: 20,
      blueprint: [
        { skill: "research", complexity: 1, count: 2 },
        { skill: "research", complexity: 2, count: 2 },
        { skill: "critical-thinking", complexity: 3, count: 2 },
        { skill: "creativity", complexity: 2, count: 1 },
      ],
    })).id;
    await teacher.call("POST", `/teaching/templates/${templateId}/status`, { status: "published" });
    await teacher.call("PUT", `/teaching/templates/${templateId}/assignments/${classId}`, { dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10) });

    console.log("\nOption order");
    const bank = new Map((await teacher.call<{ items: Item[] }>("GET", "/teaching/items?status=approved")).items.map((i) => [i.id, i]));
    const order = (p: { questions: Question[] }) => p.questions.map((q) => q.options.map((o) => o.key).join("")).join("|");
    const { attemptId } = await student.call("POST", `/me/assessments/${templateId}/start`);
    const paper1 = await student.call<{ questions: Question[] }>("GET", `/me/attempts/${attemptId}`);
    const paper2 = await student.call<{ questions: Question[] }>("GET", `/me/attempts/${attemptId}`);
    check(order(paper1) === order(paper2), "the option order is the same on reload");
    const mc = paper1.questions.filter((q) => q.type === "multiple_choice");
    const reordered = mc.filter((q) => q.options.map((o) => o.key).join("") !== bank.get(q.itemId)!.options.map((o) => o.key).join("")).length;
    check(reordered > 0, `options are shuffled (${reordered} of ${mc.length} multiple-choice questions in a different order)`);
    for (const q of paper1.questions) {
      const item = bank.get(q.itemId)!;
      await student.call("PUT", `/me/attempts/${attemptId}/responses`, { itemId: q.itemId, answer: q.type === "multiple_choice" ? item.answer.correctOption : item.answer.modelAnswer });
    }
    await student.call("POST", `/me/attempts/${attemptId}/submit`);
    const marking = await teacher.call<{ questions: { itemId: string; type: string; points: number; maxPoints: number }[] }>("GET", `/teaching/marking/${attemptId}`);
    const marks = Object.fromEntries(marking.questions.map((q) => [q.itemId, q.type === "multiple_choice" ? q.points : q.maxPoints]));
    const saved = await teacher.call("POST", `/teaching/marking/${attemptId}`, { marks, feedback: "Test feedback" });
    check(saved.result?.percent === 100, `choosing the correct keys from a shuffled paper scores 100% (${saved.result?.percent}%)`);

    // The classmate picks the first option on screen each time and gets half marks for the written answer.
    const { attemptId: attempt2 } = await classmate.call("POST", `/me/assessments/${templateId}/start`);
    const classmatePaper = await classmate.call<{ questions: Question[] }>("GET", `/me/attempts/${attempt2}`);
    check(order(classmatePaper) !== order(paper1), "two students get the options in different orders");
    for (const q of classmatePaper.questions) await classmate.call("PUT", `/me/attempts/${attempt2}/responses`, { itemId: q.itemId, answer: q.type === "multiple_choice" ? q.options[0].key : "A hat." });
    await classmate.call("POST", `/me/attempts/${attempt2}/submit`);
    const marking2 = await teacher.call<{ questions: { itemId: string; type: string; points: number }[] }>("GET", `/teaching/marking/${attempt2}`);
    await teacher.call("POST", `/teaching/marking/${attempt2}`, { marks: Object.fromEntries(marking2.questions.map((q) => [q.itemId, q.type === "multiple_choice" ? q.points : 1])), feedback: "Test feedback" });
    await teacher.call("POST", "/teaching/marking/release", { ids: [attemptId, attempt2] });

    console.log("\nCoins");
    type Breakdown = { complexity: number; score: number; max: number; coins: number };
    const expected = (q: Breakdown) => (q.score && q.max ? Math.round((10 * q.complexity * Math.min(q.score, q.max)) / q.max) : 0);
    const result = await student.call<{ questionBreakdown: Breakdown[]; coinsEarned: number }>("GET", `/me/results/latest?attempt=${attemptId}`);
    check(result.questionBreakdown.every((q) => typeof q.complexity === "number" && q.coins === expected(q)), "each answer's coins = 10 × complexity × share of marks");
    const sum = result.questionBreakdown.reduce((total, q) => total + q.coins, 0);
    check(sum === result.coinsEarned, `the answers add up to the result's coins (${sum} = ${result.coinsEarned})`);
    console.log("    ", result.questionBreakdown.map((q) => `L${q.complexity} ${q.score}/${q.max} → ${q.coins}`).join(", "));
    const other = await classmate.call<{ questionBreakdown: Breakdown[] }>("GET", "/me/results/latest");
    check(other.questionBreakdown.every((q) => q.coins === expected(q)), "the same holds for a classmate's partly correct result");
    console.log("    ", other.questionBreakdown.map((q) => `L${q.complexity} ${q.score}/${q.max} → ${q.coins}`).join(", "));

    console.log("\nBlockchain check (school admin)");
    const sync = await withTenant(tenant, () => syncWalletEventsToLedger()).catch((error) => ({ committed: 0, alreadyOnLedger: 0, failed: [describeLedgerError(error)] }));
    if (sync.failed.length) console.log(`     Couldn't write to the blockchain: ${JSON.stringify(sync.failed[0]).slice(0, 300)}\n     Is it running? Dev machine: pnpm fabric:status. Server: sudo dsw status`);
    const overview = await admin.call("GET", `/ledger/overview?wallet=${encodeURIComponent(studentMe.walletId)}`);
    check(overview.waiting === 0, `every coin record reached the blockchain (waiting ${overview.waiting})`);
    check(!("blocks" in overview) && !("network" in overview) && !JSON.stringify(overview).includes("txId"), "no blocks, network details or transaction IDs in the school's view");
    check(overview.reachable && overview.skills.length > 0 && overview.skills.every((s: { onLedger: number; inSchool: number }) => s.onLedger === s.inSchool), `the student's coins match the blockchain in ${overview.skills.length} skills`);
    check(overview.results.length > 0 && overview.results.every((r: { status: string }) => r.status === "genuine"), `all ${overview.results.length} of the student's results are unchanged`);
    const allCheck = await admin.call("GET", "/ledger/check-all");
    check(allCheck.reachable && allCheck.problems === 0 && allCheck.checked === 2, `check every student: ${allCheck.checked} checked, ${allCheck.problems} problems`);
    check((await teacher.raw("GET", "/ledger/check-all")).status === 403, "teachers can't open the blockchain check");

    console.log("\nSigned share link");
    const link = await student.call("POST", "/me/verification-links", { skills: ["research", "critical-thinking"], expiresInDays: 7 });
    const links = await student.call("GET", "/me/verification-links");
    check(/^[0-9a-f]{4}( [0-9a-f]{4}){7}$/.test(links.keyFingerprint ?? ""), `the student's key fingerprint is shown (${links.keyFingerprint})`);
    const verified = await new Client("employer").call("GET", `/verify/${link.code}`);
    const sig = verified.signature;
    check(sig?.algorithm === "Ed25519" && sig.fingerprint === links.keyFingerprint, "the employer's page is signed with the student's key");
    const publicKey = createPublicKey({ key: Buffer.from(sig.publicKey, "base64"), format: "der", type: "spki" });
    check(verify(null, Buffer.from(sig.statement), publicKey, Buffer.from(sig.value, "base64")), "the signature checks out with Node's crypto");
    const tampered = sig.statement.replace(/"score":(\d+)/, (_: string, n: string) => `"score":${Number(n) + 1}`);
    check(tampered !== sig.statement && !verify(null, Buffer.from(tampered), publicKey, Buffer.from(sig.value, "base64")), "changing one score breaks the signature");
    const statement = JSON.parse(sig.statement);
    check(statement.walletId === verified.credential.id && statement.skills.length === verified.credential.skills.length, "the signed statement matches what is shown");
    const again = await new Client("employer").call("GET", `/verify/${link.code}`);
    check(again.signature.publicKey === sig.publicKey, "the key stays the same across views");
  } finally {
    server.close();
    await closeLedgerConnections().catch(() => {});
    await dropTenantData(tenant).catch((error) => console.warn(`Couldn't remove the test school: ${error.message}`));
    await withTenant(platformTenant(), async () => {
      await SchoolRegistryModel.deleteMany({ slug });
      await AccountEmailModel.deleteMany({ email: { $regex: `${run}@e2e\\.test$` } });
      await UserModel.deleteMany({ email: kEmail });
    });
    await disconnectFromDatabase();
  }
  console.log(failures ? `\n${failures} check(s) failed.\n` : "\nAll checks passed.\n");
  process.exitCode = failures ? 1 : 0;
}

await main().catch((error) => {
  console.error(`  FAIL the test stopped: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
