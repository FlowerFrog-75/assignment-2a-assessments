// Sign-up with class codes (students) and a school's staff code (teachers). Codes are
// unique across schools, so the code says which school the new account joins.
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { ClassGroupModel, SchoolModel, SchoolRegistryModel, UserModel, appendAuditLog, currentSchool, findAccountTenant, forEachSchool, tenantForSlug, type UserDocument } from "../db/models";
import { currentSchoolTenant, platformTenant, withTenant, type SchoolTenant } from "../db/tenant";
import { currentUser, isAdminLike, requireAuth, requireRole, sampleModeEnabled, startSession } from "../auth/session";
import { rateLimit } from "../auth/rate-limit";
import { hashPassword } from "../security/password";
import { decryptSecret, encryptSecret } from "../security/secrets";
import { checkPasswordStrength, publicUser } from "./auth";
import { ApiError } from "./data";

export const signupRoutes = Router();

// No look-alike characters (I, O, 0, 1), so codes are easy to read off a whiteboard.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const makeCode = (length: number) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
/** "k7q2-m9xd " → "K7Q2M9XD" */
export const normalizeCode = (input: unknown) => String(input ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
/** "K7Q2M9XD" → "K7Q2-M9XD" */
export const formatCode = (code: string) => code.match(/.{1,4}/g)?.join("-") ?? code;

const CLASS_CODE_LENGTH = 8; // 40 bits: can't be guessed
const STAFF_CODE_LENGTH = 12; // 60 bits

function sameCode(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A new wallet ID, e.g. KGSC-2026-JS-4821 (prefix and year from School Settings). */
export async function newWalletId(firstName: string, lastName: string): Promise<string> {
  const school = await currentSchool();
  const { slug } = currentSchoolTenant();
  const entry = await withTenant(platformTenant(), () => SchoolRegistryModel.findOne({ slug }, { walletPrefix: 1 }).lean());
  const prefix = entry?.walletPrefix ?? school?.walletPrefix ?? "DSW";
  const year = school?.academicYear ?? new Date().getFullYear();
  const letters = `${firstName[0] ?? "X"}${lastName[0] ?? "X"}`.toUpperCase().replace(/[^A-Z]/g, "X");
  for (let i = 0; i < 20; i++) {
    const id = `${prefix}-${year}-${letters}-${randomInt(1000, 10000)}`;
    if (!(await UserModel.exists({ walletId: id }))) return id;
  }
  return `${prefix}-${year}-${letters}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

function audit(req: Request, user: UserDocument, action: string, label: string, details: Record<string, unknown> = {}) {
  return appendAuditLog({
    actor: user._id,
    actorRole: user.role,
    action,
    resource: { type: "user", id: user._id.toString() },
    subjectStudent: user.role === "student" ? user._id : undefined,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: "success",
    details: { label, ...details },
  });
}

function text(value: unknown, field: string, max = 100): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new ApiError(400, "missing_field", `${field} is required`);
  if (trimmed.length > max) throw new ApiError(400, "too_long", `${field} can be at most ${max} characters`);
  return trimmed;
}

function email(value: unknown): string {
  const address = text(value, "Email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new ApiError(400, "invalid_email", "That email address doesn't look right");
  return address;
}

async function assertEmailFree(address: string) {
  if (await UserModel.exists({ email: address })) {
    throw new ApiError(409, "email_taken", "There's already an account with that email. Sign in instead, or ask your administrator to reset the password.");
  }
}

export const SAMPLE_PASSWORD = "password123";

const SAMPLE_EMAILS = ["student@sample.school", "teacher@sample.school", "admin@sample.school"];

/** GET /api/signup/status: whether a Kanavoogle account exists yet, and sample logins for the sign-in page. */
signupRoutes.get("/signup/status", async (_req, res) => {
  const kanavoogleReady = (await withTenant(platformTenant(), () => UserModel.exists({ role: "kanavoogle", status: "active" }))) !== null;
  let sample = null;
  if (sampleModeEnabled()) {
    const accounts: { role: string; name: string; email: string }[] = [];
    for (const address of SAMPLE_EMAILS) {
      const key = await findAccountTenant(address);
      const tenant = key && key !== "platform" ? await tenantForSlug(key) : null;
      const user = tenant && (await withTenant(tenant, () => UserModel.findOne({ email: address, sample: true, status: "active" }, { firstName: 1, lastName: 1, role: 1 }).lean()));
      if (user) accounts.push({ role: user.role, name: `${user.firstName} ${user.lastName}`, email: address });
    }
    if (accounts.length) sample = { password: SAMPLE_PASSWORD, accounts };
  }
  res.json({ kanavoogleReady, sample });
});

type CodeMatch =
  | { kind: "student"; classGroup: InstanceType<typeof ClassGroupModel> }
  | { kind: "staff" };

const INVALID_CODE = "That code isn't valid. Check it with your teacher or school (it may have been turned off).";

/** Looks a code up in the current school only. */
async function matchCodeHere(code: string): Promise<CodeMatch | null> {
  if (code.length === CLASS_CODE_LENGTH) {
    const classGroup = await ClassGroupModel.findOne({ joinCode: code, joinEnabled: true, archived: false });
    if (classGroup) return { kind: "student", classGroup };
  }
  if (code.length === STAFF_CODE_LENGTH) {
    const school = await SchoolModel.findOne().select("+staffCode");
    if (school?.staffCodeEnabled && school.staffCode && sameCode(code, decryptSecret(school.staffCode))) return { kind: "staff" };
  }
  return null;
}

/** Finds which school a code belongs to. The caller continues inside that school. */
async function findCode(input: unknown): Promise<{ tenant: SchoolTenant; match: CodeMatch }> {
  const code = normalizeCode(input);
  if (code.length !== CLASS_CODE_LENGTH && code.length !== STAFF_CODE_LENGTH) throw new ApiError(404, "invalid_code", INVALID_CODE);
  for (const { tenant, result } of await forEachSchool(() => matchCodeHere(code))) {
    if (result) return { tenant, match: result };
  }
  throw new ApiError(404, "invalid_code", INVALID_CODE);
}

/** POST /api/signup/lookup { code }: what the code is for, before the form is filled in. */
signupRoutes.post("/signup/lookup", rateLimit("signup-lookup", 300, 10 * 60_000), async (req, res) => {
  const { tenant, match } = await findCode(req.body?.code);
  await withTenant(tenant, async () => {
  const school = await currentSchool();
  if (match.kind === "staff") {
    res.json({ kind: "staff", school: school?.name ?? null });
    return;
  }
  const teachers = await UserModel.find({ _id: { $in: match.classGroup.teachers } }, { firstName: 1, lastName: 1 }).lean();
  res.json({
    kind: "student",
    school: school?.name ?? null,
    className: match.classGroup.name,
    subject: match.classGroup.subject,
    yearLevel: match.classGroup.yearLevel ?? null,
    teachers: teachers.map((t) => `${t.firstName} ${t.lastName}`),
  });
  });
});

/** POST /api/signup { code, firstName, lastName, email, password, yearLevel? } */
signupRoutes.post("/signup", rateLimit("signup", 300, 10 * 60_000), async (req, res) => {
  const { tenant, match } = await findCode(req.body?.code);
  const firstName = text(req.body?.firstName, "First name");
  const lastName = text(req.body?.lastName, "Last name");
  const address = email(req.body?.email);
  const password = checkPasswordStrength(req.body?.password);
  await withTenant(tenant, async () => {
  await assertEmailFree(address);
  const school = await currentSchool();

  if (match.kind === "staff") {
    const user = await UserModel.create({ email: address, firstName, lastName, role: "teacher", passwordHash: await hashPassword(password), school: school?.name });
    await startSession(req, res, user, false); // they set up 2FA next (setupRequired)
    await audit(req, user, "user.signup", `Teacher signed up with the staff code: ${firstName} ${lastName}`);
    res.status(201).json({ user: publicUser(user) });
    return;
  }

  const year = Number(req.body?.yearLevel);
  const user = await UserModel.create({
    email: address,
    firstName,
    lastName,
    role: "student",
    passwordHash: await hashPassword(password),
    yearLevel: Number.isInteger(year) && year >= 1 && year <= 12 ? year : match.classGroup.yearLevel ?? undefined,
    walletId: await newWalletId(firstName, lastName),
    school: school?.name,
  });
  await ClassGroupModel.updateOne({ _id: match.classGroup._id }, { $addToSet: { students: user._id } });
  await startSession(req, res, user, false);
  await audit(req, user, "user.signup", `Student signed up and joined ${match.classGroup.name}`);
  res.status(201).json({ user: publicUser(user) });
  });
});

/** POST /api/me/classes/join { code }: a signed-in student joins another class. */
signupRoutes.post("/me/classes/join", requireAuth(), requireRole("student"), rateLimit("join", 60, 10 * 60_000), async (req, res) => {
  const me = currentUser(req);
  const match = await matchCodeHere(normalizeCode(req.body?.code));
  if (!match) throw new ApiError(404, "invalid_code", INVALID_CODE);
  if (match.kind !== "student") throw new ApiError(400, "not_a_class_code", "That's a staff code, not a class code");
  await ClassGroupModel.updateOne({ _id: match.classGroup._id }, { $addToSet: { students: me._id } });
  await audit(req, me, "class.join", `Joined ${match.classGroup.name} with its class code`);
  res.json({ className: match.classGroup.name });
});

/** POST /api/classes/:id/join-code { enabled?, regenerate? }: teachers of the class, or admins. */
signupRoutes.post("/classes/:id/join-code", requireAuth(), requireRole("teacher", "admin"), async (req, res) => {
  const me = currentUser(req);
  const id = String(req.params.id);
  if (!Types.ObjectId.isValid(id)) throw new ApiError(400, "invalid_id", "That class ID isn't valid");
  const classGroup = await ClassGroupModel.findOne({ _id: id, ...(isAdminLike(me) ? {} : { teachers: me._id }) });
  if (!classGroup) throw new ApiError(404, "class_not_found", "Class not found (or not one of yours)");
  if (req.body?.regenerate || !classGroup.joinCode) {
    for (let i = 0; i < 5; i++) {
      const code = makeCode(CLASS_CODE_LENGTH);
      // Unique across every school, because sign-up finds the school from the code.
      const taken = (await forEachSchool(async () => (await ClassGroupModel.exists({ joinCode: code })) !== null)).some((r) => r.result);
      if (!taken) {
        classGroup.joinCode = code;
        break;
      }
    }
  }
  if (typeof req.body?.enabled === "boolean") classGroup.joinEnabled = req.body.enabled;
  await classGroup.save();
  await appendAuditLog({
    actor: me._id,
    actorRole: me.role,
    action: "class.join_code",
    resource: { type: "class", id: classGroup._id.toString() },
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: "success",
    details: { label: `${classGroup.name}: class code ${classGroup.joinEnabled ? "on" : "off"}${req.body?.regenerate ? " (new code)" : ""}` },
  });
  res.json({ joinCode: formatCode(classGroup.joinCode!), joinEnabled: classGroup.joinEnabled });
});

/** The current staff code, for School Settings. */
export async function staffCodeInfo() {
  const school = await SchoolModel.findOne().select("+staffCode");
  return { staffCode: school?.staffCode ? formatCode(decryptSecret(school.staffCode)) : null, staffCodeEnabled: Boolean(school?.staffCodeEnabled) };
}

/** POST /api/admin/school/staff-code { enabled?, regenerate? } */
signupRoutes.post("/admin/school/staff-code", requireAuth(), requireRole("admin"), async (req, res) => {
  const me = currentUser(req);
  const school = await SchoolModel.findOne().select("+staffCode");
  if (!school) throw new ApiError(409, "no_school", "Save the school settings first");
  if (req.body?.regenerate || !school.staffCode) school.staffCode = encryptSecret(makeCode(STAFF_CODE_LENGTH));
  if (typeof req.body?.enabled === "boolean") school.staffCodeEnabled = req.body.enabled;
  await school.save();
  await appendAuditLog({
    actor: me._id,
    actorRole: me.role,
    action: "school.staff_code",
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: "success",
    details: { label: `Staff sign-up code ${school.staffCodeEnabled ? "on" : "off"}${req.body?.regenerate ? " (new code)" : ""}` },
  });
  res.json(await staffCodeInfo());
});
