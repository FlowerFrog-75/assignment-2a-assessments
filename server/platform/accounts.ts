// Creating schools and Kanavoogle staff accounts. Used by the platform API, the installer
// and the sample-school script, so every path applies the same rules.
import type { Types } from "mongoose";
import { SchoolModel, SchoolRegistryModel, SessionModel, UserModel, appendAuditLog } from "../db/models";
import { createIndexesFor, platformTenant, schoolTenant, SLUG_PATTERN, withTenant, type SchoolTenant } from "../db/tenant";
import { hashPassword, temporaryPassword } from "../security/password";

export class PlatformError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = "PlatformError";
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clean(value: unknown, field: string, max: number, required = true): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (required && !text) throw new PlatformError("missing_field", `${field} is required`);
  if (text.length > max) throw new PlatformError("too_long", `${field} can be at most ${max} characters`);
  return text;
}

/** "St Mary's College" → "stmaryscollege" (at most 20 characters). */
export function slugFrom(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^[0-9]+/, "").slice(0, 20);
  return slug.length >= 2 ? slug : `school${Date.now().toString(36)}`.slice(0, 20);
}

export type NewSchool = {
  name: string;
  shortName?: string;
  slug?: string;
  walletPrefix: string;
  timezone?: string;
  admin: { firstName: string; lastName: string; email: string };
  /** For the sample school only: a fixed password instead of a temporary one. */
  adminPassword?: string;
  sample?: boolean;
  createdBy?: Types.ObjectId;
};

/** Creates a school, its database and its first administrator. Returns a one-time temporary password. */
export async function createSchool(input: NewSchool): Promise<{ tenant: SchoolTenant; walletPrefix: string; admin: { email: string; temporaryPassword: string | null } }> {
  const name = clean(input.name, "School name", 200);
  const shortName = clean(input.shortName, "Short name", 40, false);
  const slug = (input.slug ? clean(input.slug, "Web name", 20).toLowerCase() : slugFrom(shortName || name)).replace(/[^a-z0-9]/g, "");
  if (!SLUG_PATTERN.test(slug)) throw new PlatformError("invalid_slug", "The school's short web name must be 2-20 letters or numbers, starting with a letter");
  const walletPrefix = clean(input.walletPrefix, "Wallet ID prefix", 6).toUpperCase();
  if (!/^[A-Z]{2,6}$/.test(walletPrefix)) throw new PlatformError("invalid_prefix", "The wallet ID prefix must be 2-6 capital letters, e.g. RHS");
  const timezone = clean(input.timezone, "Time zone", 60, false) || "Australia/Brisbane";
  try {
    Intl.DateTimeFormat("en-AU", { timeZone: timezone });
  } catch {
    throw new PlatformError("invalid_timezone", "Unknown time zone (use a name like Australia/Brisbane)");
  }
  const firstName = clean(input.admin?.firstName, "Administrator's first name", 100);
  const lastName = clean(input.admin?.lastName, "Administrator's last name", 100);
  const email = clean(input.admin?.email, "Administrator's email", 254).toLowerCase();
  if (!EMAIL.test(email)) throw new PlatformError("invalid_email", "The administrator's email doesn't look right");

  await withTenant(platformTenant(), async () => {
    if (await SchoolRegistryModel.exists({ slug })) throw new PlatformError("slug_taken", `Another school already uses the web name "${slug}". Choose a different one.`, 409);
    if (await SchoolRegistryModel.exists({ walletPrefix })) throw new PlatformError("prefix_taken", `Another school already uses the wallet ID prefix ${walletPrefix}. Choose a different one.`, 409);
    await SchoolRegistryModel.create({ slug, name, walletPrefix, createdBy: input.createdBy });
  });

  const tenant = schoolTenant({ slug, name });
  try {
    const password = input.adminPassword ?? temporaryPassword();
    await withTenant(tenant, async () => {
      await createIndexesFor(tenant);
      await SchoolModel.create({ name, shortName: shortName || undefined, timezone, walletPrefix, academicYear: new Date().getFullYear(), term: 1 });
      const admin = await UserModel.create({
        email,
        firstName,
        lastName,
        role: "admin",
        passwordHash: await hashPassword(password),
        mustChangePassword: !input.adminPassword,
        sample: Boolean(input.sample),
        school: name,
      });
      await appendAuditLog({
        actor: input.createdBy ?? null,
        actorRole: input.createdBy ? "kanavoogle" : "system",
        action: "school.create",
        resource: { type: "user", id: admin._id.toString() },
        status: "success",
        details: { label: `School created by Kanavoogle, first administrator ${firstName} ${lastName}` },
      });
    });
    return { tenant, walletPrefix, admin: { email, temporaryPassword: input.adminPassword ? null : password } };
  } catch (error) {
    // Don't leave a half-made school in the list (for example when the admin's email is taken).
    await withTenant(platformTenant(), () => SchoolRegistryModel.deleteOne({ slug }));
    await withTenant(tenant, () => SchoolModel.deleteMany({})).catch(() => undefined);
    throw error;
  }
}

/** Creates a Kanavoogle staff account. Returns a one-time temporary password unless one was given. */
export async function createKanavoogleUser(input: { firstName: string; lastName: string; email: string; password?: string; createdBy?: Types.ObjectId }) {
  const firstName = clean(input.firstName, "First name", 100);
  const lastName = clean(input.lastName, "Last name", 100);
  const email = clean(input.email, "Email", 254).toLowerCase();
  if (!EMAIL.test(email)) throw new PlatformError("invalid_email", "That email address doesn't look right");
  if (input.password !== undefined && input.password.length < 10) throw new PlatformError("weak_password", "Passwords must be at least 10 characters");
  const password = input.password ?? temporaryPassword();
  return withTenant(platformTenant(), async () => {
    await createIndexesFor(platformTenant());
    const user = await UserModel.create({
      email,
      firstName,
      lastName,
      role: "kanavoogle",
      passwordHash: await hashPassword(password),
      // A password typed into the installer is theirs already; a generated one must be replaced.
      mustChangePassword: input.password === undefined,
    });
    await appendAuditLog({
      actor: input.createdBy ?? null,
      actorRole: input.createdBy ? "kanavoogle" : "system",
      action: "user.create",
      resource: { type: "user", id: user._id.toString() },
      status: "success",
      details: { label: `Kanavoogle account created: ${firstName} ${lastName}` },
    });
    return { user, temporaryPassword: input.password === undefined ? password : null };
  });
}

/** Resets someone's password (and 2FA) in the current tenant, signing them out everywhere. */
export async function resetAccount(email: string): Promise<{ firstName: string; lastName: string; temporaryPassword: string }> {
  const user = await UserModel.findOne({ email: email.trim().toLowerCase() });
  if (!user) throw new PlatformError("user_not_found", `No account with email ${email}`, 404);
  const password = temporaryPassword();
  await UserModel.updateOne(
    { _id: user._id },
    { $set: { passwordHash: await hashPassword(password), mustChangePassword: true, failedLogins: 0, "twoFactor.enabled": false }, $unset: { lockedUntil: "", "twoFactor.secret": "", "twoFactor.pendingSecret": "", "twoFactor.lastUsedStep": "", "twoFactor.enrolledAt": "" } },
  );
  await SessionModel.deleteMany({ user: user._id });
  return { firstName: user.firstName, lastName: user.lastName, temporaryPassword: password };
}
