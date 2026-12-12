// Mounted at /api/platform, for Kanavoogle staff: schools, the Kanavoogle team, system status
// and the blockchain across schools. Always runs in the platform database.
import { readFile, statfs } from "node:fs/promises";
import { Router, type Request } from "express";
import { Types } from "mongoose";
import mongoose from "../db/mongoose";
import {
  AssessmentAttemptModel,
  AssessmentTemplateModel,
  AuditLogModel,
  ClassGroupModel,
  SchoolRegistryModel,
  SessionModel,
  UserModel,
  WalletEventModel,
  appendAuditLog,
  listSchools,
  tenantForSlug,
  PlatformSettingsModel,
  type UserDocument,
} from "../db/models";
import { platformTenant, schoolTenant, withTenant } from "../db/tenant";
import { currentUser, endAllSessions, requireAuth, requireRole, sampleModeEnabled } from "../auth/session";
import { createKanavoogleUser, createSchool, resetAccount } from "../platform/accounts";
import { auditSchoolLedger } from "../platform/ledger-audit";
import { describeLedgerError, getChainInfo, getRecentBlocks } from "../ledger";
import { aiStatus } from "../ai/provider";
import { ApiError } from "./data";
import { formatTimestamp } from "./format";
import { encryptSecret } from "../security/secrets";

const CHAIN_BLOCKS_CHECKED = 20;

export const platformRoutes = Router();
platformRoutes.use((_req, _res, next) => withTenant(platformTenant(), () => next()));
const kanavoogle = [requireAuth(), requireRole("kanavoogle")];

function audit(req: Request, me: UserDocument, action: string, label: string) {
  return appendAuditLog({ actor: me._id, actorRole: "kanavoogle", action, ip: req.ip, userAgent: req.get("user-agent"), status: "success", details: { label } });
}

/** GET /platform/ai: shared AI provider configuration. */
platformRoutes.get("/ai", ...kanavoogle, async (_req, res) => {
  const settings = await PlatformSettingsModel.findOne({ key: "global" })
    .select("+anthropicApiKey");

  const hasStoredPlatformApiKey = Boolean(settings?.anthropicApiKey);
  const hasEnvironmentApiKey = Boolean(process.env.ANTHROPIC_API_KEY);

  res.json({
    hasPlatformApiKey: hasStoredPlatformApiKey || hasEnvironmentApiKey,
    hasStoredPlatformApiKey,
    hasEnvironmentApiKey,
    ai: await aiStatus(),
  });
});

/** PUT /platform/ai { anthropicApiKey?, clearPlatformApiKey? } */
platformRoutes.put("/ai", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const body = req.body ?? {};

  if (
    body.anthropicApiKey !== undefined &&
    typeof body.anthropicApiKey !== "string"
  ) {
    throw new ApiError(400, "invalid_field", "Anthropic API key must be text");
  }

  if (
    body.clearPlatformApiKey !== undefined &&
    typeof body.clearPlatformApiKey !== "boolean"
  ) {
    throw new ApiError(400, "invalid_field", "clearPlatformApiKey must be true or false");
  }

  const apiKey = body.anthropicApiKey?.trim() ?? "";

  if (apiKey.length > 500) {
    throw new ApiError(400, "invalid_field", "Anthropic API key is too long");
  }

  if (apiKey && body.clearPlatformApiKey === true) {
    throw new ApiError(400, "invalid_field", "Cannot set and clear the API key at the same time");
  }

  const settings =
    (await PlatformSettingsModel.findOne({ key: "global" }).select("+anthropicApiKey")) ??
    new PlatformSettingsModel({ key: "global" });

  if (apiKey) {
    settings.anthropicApiKey = encryptSecret(apiKey);
  } else if (body.clearPlatformApiKey === true) {
    settings.anthropicApiKey = undefined;
  }

  await settings.save();

  await audit(
    req,
    me,
    "platform.ai.update",
    apiKey
      ? "Platform Anthropic API key updated"
      : body.clearPlatformApiKey
        ? "Platform Anthropic API key cleared"
        : "Platform AI settings checked",
  );

  res.json({
    ok: true,
    hasStoredPlatformApiKey: Boolean(settings.anthropicApiKey),
    hasEnvironmentApiKey: Boolean(process.env.ANTHROPIC_API_KEY),
  });
});

async function schoolFor(slug: string) {
  const tenant = await tenantForSlug(String(slug), { activeOnly: false });
  if (!tenant) throw new ApiError(404, "school_not_found", "That school doesn't exist");
  return tenant;
}

/** GET /platform/schools: every school with a few numbers. */
platformRoutes.get("/schools", ...kanavoogle, async (_req, res) => {
  const schools = await SchoolRegistryModel.find().sort({ name: 1 }).lean();
  const rows = [];
  for (const school of schools) {
    const counts = await withTenant(schoolTenant(school), async () => {
      const [students, teachers, admins, classes, assessments, results, waitingCoins, last] = await Promise.all([
        UserModel.countDocuments({ role: "student", status: "active" }),
        UserModel.countDocuments({ role: "teacher", status: "active" }),
        UserModel.countDocuments({ role: "admin", status: "active" }),
        ClassGroupModel.countDocuments({ archived: false }),
        AssessmentTemplateModel.countDocuments({ status: "published" }),
        AssessmentAttemptModel.countDocuments({ status: "released" }),
        WalletEventModel.countDocuments({ "ledger.status": { $in: ["pending", "failed"] } }),
        AuditLogModel.findOne({}, { at: 1 }).sort({ seq: -1 }).lean(),
      ]);
      return { students, teachers, admins, classes, assessments, results, waitingCoins, lastActivity: last ? formatTimestamp(last.at) : null };
    });
    rows.push({ slug: school.slug, name: school.name, walletPrefix: school.walletPrefix, status: school.status, created: formatTimestamp(school.createdAt), ...counts });
  }
  res.json({ schools: rows });
});

/** POST /platform/schools { name, shortName?, slug?, walletPrefix, timezone?, admin: { firstName, lastName, email } } */
platformRoutes.post("/schools", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const body = req.body ?? {};
  const created = await createSchool({ name: body.name, shortName: body.shortName, slug: body.slug, walletPrefix: body.walletPrefix, timezone: body.timezone, admin: body.admin ?? {}, createdBy: me._id });
  await audit(req, me, "school.create", `School created: ${created.tenant.name} (${created.tenant.slug}), administrator ${created.admin.email}`);
  res.status(201).json({ slug: created.tenant.slug, name: created.tenant.name, walletPrefix: created.walletPrefix, admin: created.admin });
});

/** PATCH /platform/schools/:slug { status: "active" | "suspended" }. Suspending signs everyone in that school out. */
platformRoutes.patch("/schools/:slug", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const tenant = await schoolFor(String(req.params.slug));
  const status = req.body?.status;
  if (status !== "active" && status !== "suspended") throw new ApiError(400, "invalid_status", "Choose active or suspended");
  await SchoolRegistryModel.updateOne({ slug: tenant.slug }, { $set: { status } });
  if (status === "suspended") await withTenant(tenant, () => SessionModel.deleteMany({}));
  await audit(req, me, `school.${status === "active" ? "reactivate" : "suspend"}`, `${tenant.name}: ${status === "active" ? "reactivated" : "suspended"}`);
  res.json({ ok: true });
});

/** POST /platform/schools/:slug/reset-account { email }: a new temporary password (and 2FA reset) for someone at that school. */
platformRoutes.post("/schools/:slug/reset-account", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const tenant = await schoolFor(String(req.params.slug));
  const email = String(req.body?.email ?? "");
  const result = await withTenant(tenant, async () => {
    const reset = await resetAccount(email);
    await appendAuditLog({ actor: me._id, actorRole: "kanavoogle", action: "user.password.reset", status: "success", ip: req.ip, details: { label: `Password and 2FA reset by Kanavoogle: ${reset.firstName} ${reset.lastName}` } });
    return reset;
  });
  await audit(req, me, "user.password.reset", `${tenant.name}: password reset for ${email}`);
  res.json({ name: `${result.firstName} ${result.lastName}`, temporaryPassword: result.temporaryPassword });
});

/** GET /platform/team: Kanavoogle staff accounts. */
platformRoutes.get("/team", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const users = await UserModel.find({ role: "kanavoogle" }).sort({ lastName: 1, firstName: 1 }).lean();
  res.json({
    team: users.map((u) => ({
      id: u._id.toString(),
      name: `${u.firstName} ${u.lastName}`,
      email: u.email,
      status: u.status,
      twoFactor: Boolean(u.twoFactor?.enabled),
      lastLogin: u.lastLoginAt ? formatTimestamp(u.lastLoginAt) : null,
      me: u._id.equals(me._id),
    })),
  });
});

/** POST /platform/team { firstName, lastName, email } → temporary password, shown once. */
platformRoutes.post("/team", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const { user, temporaryPassword } = await createKanavoogleUser({ firstName: req.body?.firstName, lastName: req.body?.lastName, email: req.body?.email, createdBy: me._id });
  res.status(201).json({ email: user.email, temporaryPassword });
});

/** PATCH /platform/team/:id { status: "active" | "deactivated" } */
platformRoutes.patch("/team/:id", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const id = String(req.params.id);
  if (!Types.ObjectId.isValid(id)) throw new ApiError(400, "invalid_id", "That ID isn't valid");
  const user = await UserModel.findOne({ _id: id, role: "kanavoogle" });
  if (!user) throw new ApiError(404, "user_not_found", "Account not found");
  const status = req.body?.status;
  if (status !== "active" && status !== "deactivated") throw new ApiError(400, "invalid_status", "Choose active or deactivated");
  if (status === "deactivated") {
    if (user._id.equals(me._id)) throw new ApiError(409, "self", "You can't deactivate your own account");
    const others = await UserModel.countDocuments({ role: "kanavoogle", status: "active", _id: { $ne: user._id } });
    if (others === 0) throw new ApiError(409, "last_account", "This is the only active Kanavoogle account");
    await endAllSessions(user._id);
  }
  user.status = status;
  await user.save();
  await audit(req, me, `user.${status === "active" ? "reactivate" : "deactivate"}`, `Kanavoogle account ${status}: ${user.email}`);
  res.json({ ok: true });
});

/** POST /platform/team/:id/reset → temporary password (and 2FA reset) for a Kanavoogle colleague. */
platformRoutes.post("/team/:id/reset", ...kanavoogle, async (req, res) => {
  const me = currentUser(req);
  const id = String(req.params.id);
  if (!Types.ObjectId.isValid(id)) throw new ApiError(400, "invalid_id", "That ID isn't valid");
  const user = await UserModel.findOne({ _id: id, role: "kanavoogle" });
  if (!user) throw new ApiError(404, "user_not_found", "Account not found");
  const result = await resetAccount(user.email);
  await audit(req, me, "user.password.reset", `Kanavoogle account reset: ${user.email}`);
  res.json({ temporaryPassword: result.temporaryPassword });
});

type Check = { key: string; label: string; ok: boolean; detail: string; action?: string };

/** GET /platform/status: everything that needs to be working, in plain words. */
platformRoutes.get("/status", ...kanavoogle, async (_req, res) => {
  const checks: Check[] = [];

  const started = performance.now();
  try {
    await mongoose.connection.db!.command({ ping: 1 });
    checks.push({ key: "database", label: "Database", ok: true, detail: `Answering (${Math.round(performance.now() - started)} ms)` });
  } catch {
    checks.push({ key: "database", label: "Database", ok: false, detail: "Not answering", action: "On the server, run: sudo dsw restart" });
  }

  try {
    const chain = await getChainInfo("kanavoogle");
    checks.push({ key: "blockchain", label: "Blockchain", ok: true, detail: `Running, ${chain.height} blocks (read with Kanavoogle's own copy)` });
  } catch (error) {
    checks.push({ key: "blockchain", label: "Blockchain", ok: false, detail: describeLedgerError(error), action: "On the server, run: sudo dsw restart" });
  }

  const schools = await listSchools();
  let waiting = 0;
  for (const school of schools.filter((s) => s.status === "active")) {
    waiting += await withTenant(schoolTenant(school), () => WalletEventModel.countDocuments({ "ledger.status": { $in: ["pending", "failed"] } }));
  }
  checks.push(
    waiting === 0
      ? { key: "coins", label: "Skill coins on the blockchain", ok: true, detail: "Every coin is recorded" }
      : { key: "coins", label: "Skill coins on the blockchain", ok: false, detail: `${waiting} coin record${waiting === 1 ? " is" : "s are"} waiting. The app retries every 5 minutes.`, action: "If this number doesn't go down, check the Blockchain line above." },
  );

  const backup = await readBackupStatus();
  if (!backup) {
    checks.push({ key: "backup", label: "Backups", ok: false, detail: "No backup recorded yet. They run every night at 2:30.", action: "To run one now, on the server: sudo dsw backup" });
  } else {
    const hours = (Date.now() - new Date(backup.at).getTime()) / 3_600_000;
    const fresh = backup.ok && hours < 36;
    checks.push({
      key: "backup",
      label: "Backups",
      ok: fresh,
      detail: backup.ok ? `Last backup ${formatTimestamp(new Date(backup.at))}${backup.size ? ` (${backup.size})` : ""}` : `The last backup failed (${formatTimestamp(new Date(backup.at))})`,
      action: fresh ? undefined : "On the server, run: sudo dsw backup. If it fails, run sudo dsw status.",
    });
  }

  try {
    const disk = await statfs("/");
    const free = disk.bavail * disk.bsize;
    const share = free / (disk.blocks * disk.bsize);
    const gb = (free / 1e9).toFixed(1);
    checks.push(
      share < 0.1 || free < 5e9
        ? { key: "disk", label: "Disk space", ok: false, detail: `Only ${gb} GB free`, action: "Ask your server provider for more disk space, or remove old backups." }
        : { key: "disk", label: "Disk space", ok: true, detail: `${gb} GB free` },
    );
  } catch {
    // Not available on this system.
  }

  const ai = await aiStatus();

  checks.push(
    ai.mode === "claude"
      ? {
          key: "ai",
          label: "AI assistant",
          ok: true,
          detail: ai.label,
        }
      : {
          key: "ai",
          label: "AI assistant (optional)",
          ok: true,
          detail:
            ai.mode === "offline"
              ? "Offline demo (not real AI)"
              : "Not configured for the selected provider",
          action: "To configure AI, open Kanavoogle → System status → Platform AI configuration, or ask the school administrator to configure their own key.",
        },
  );

  if (sampleModeEnabled() && process.env.NODE_ENV === "production") {
    checks.push({ key: "sample", label: "Sample accounts", ok: false, detail: "Sample accounts (password123, no 2FA) are switched on", action: "Only for demo servers. To switch off, remove SAMPLE_SCHOOL from the settings and run: sudo dsw restart" });
  }

  res.json({
    ok: checks.every((c) => c.ok),
    checks,
    schools: { active: schools.filter((s) => s.status === "active").length, suspended: schools.filter((s) => s.status === "suspended").length },
    version: process.env.APP_VERSION || "development",
  });
});

async function readBackupStatus(): Promise<{ at: string; ok: boolean; size?: string } | null> {
  try {
    const raw = JSON.parse(await readFile(process.env.BACKUP_STATUS_FILE || "/backup-status/last-backup.json", "utf8"));
    return typeof raw?.at === "string" ? { at: raw.at, ok: raw.ok !== false, size: raw.size } : null;
  } catch {
    return null;
  }
}

/** GET /platform/ledger: the blockchain, and each school's records checked against Kanavoogle's copy of it. */
platformRoutes.get("/ledger", ...kanavoogle, async (_req, res) => {
  let chain: { ok: boolean; blocks?: number; linksChecked?: number; intact?: boolean; message?: string };
  try {
    // Recompute the newest blocks' hashes and check each links to the one before.
    const [info, recent] = await Promise.all([getChainInfo("kanavoogle"), getRecentBlocks(CHAIN_BLOCKS_CHECKED + 1, "kanavoogle")]);
    const links = recent.slice(0, -1).map((block, i) => block.previousHash === recent[i + 1].hash);
    chain = { ok: true, blocks: info.height, linksChecked: links.length, intact: recent[0]?.hash === info.currentBlockHash && links.every(Boolean) };
  } catch (error) {
    chain = { ok: false, message: describeLedgerError(error) };
  }
  const schools = [];
  for (const school of await listSchools({ activeOnly: true })) {
    try {
      const audit = chain.ok ? await withTenant(schoolTenant(school), () => auditSchoolLedger({ readAs: "kanavoogle" })) : null;
      schools.push({
        slug: school.slug,
        name: school.name,
        checked: Boolean(audit),
        wallets: audit?.wallets.length ?? 0,
        problems: audit?.problems ?? 0,
        pending: audit?.pending ?? 0,
        issues: audit ? audit.wallets.filter((w) => w.problems.length).map((w) => ({ walletId: w.walletId, problems: w.problems })) : [],
      });
    } catch (error) {
      schools.push({ slug: school.slug, name: school.name, checked: false, wallets: 0, problems: 0, pending: 0, issues: [], error: describeLedgerError(error) });
    }
  }
  res.json({ chain, readAs: "KanavoogleMSP", checkedAt: formatTimestamp(new Date()), schools });
});
