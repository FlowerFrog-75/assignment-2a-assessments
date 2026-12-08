// The student screens (dashboard, wallet, results, sharing) and the teacher's Individual Results screen.
import { Router, type Request } from "express";
import { currentUser, requireAuth, requireRole } from "../auth/session";
import { questionCoins } from "../assessment/engine";
import { ensureWalletKey } from "../security/wallet-key";
import { Types } from "mongoose";
import { SKILL_KEYS, SKILLS, skillLabel, type SkillKey } from "../db/constants";
import {
  AchievementModel,
  AssessmentAttemptModel,
  AssessmentTemplateModel,
  ClassGroupModel,
  ConsentModel,
  TeacherNoteModel,
  UserModel,
  VerificationLinkModel,
  WalletEventModel,
  appendAuditLog,
  createVerificationLink,
  currentSchool,
  hasConsent,
  walletBalances,
  type UserDocument,
} from "../db/models";
import {
  ApiError,
  findStudent,
  teachesStudent,
  groupSkillAverages,
  releasedAttempts,
  skillTotals,
  skillTrends,
  templateLookup,
} from "./data";
import {
  SKILL_SHORT,
  average,
  dueLabel,
  formatDate,
  formatLongDay,
  formatShortDate,
  initials,
  levelLabel,
  signed,
  skillLevel,
} from "./format";

export const studentRoutes = Router();

studentRoutes.get("/me/dashboard", requireAuth(), requireRole("student"), async (req, res) => {
  const student = currentUser(req);
  const released = await releasedAttempts(student._id);
  const inProgress = await AssessmentAttemptModel.find({ student: student._id, status: "in_progress" });
  const classes = await ClassGroupModel.find({ students: student._id, archived: false }, { _id: 1 }).lean();
  const assigned = await AssessmentTemplateModel.find({
    status: "published",
    "assignments.classGroup": { $in: classes.map((c) => c._id) },
  });
  const templates = await templateLookup([...released, ...inProgress].map((a) => a.template));
  const totals = skillTotals(released);
  const trends = skillTrends(released);
  const coins = new Map((await walletBalances(student._id)).map((b) => [b.skill, b.coins]));
  const dueDate = (templateId: string) =>
    assigned.find((t) => t._id.toString() === templateId)?.assignments.find((a) => classes.some((c) => c._id.equals(a.classGroup)))?.dueAt;

  const startedIds = new Set([...released, ...inProgress].map((a) => a.template.toString()));
  const activeAssessments = [
    ...inProgress.map((a) => {
      const done = a.responses.filter((r) => r.answer).length;
      return {
        id: a._id.toString(),
        title: templates.get(a.template.toString())?.title ?? "Assessment",
        subject: templates.get(a.template.toString())?.subject ?? "",
        due: dueLabel(dueDate(a.template.toString())),
        progress: Math.round((done / Math.max(1, a.questions.length)) * 100),
        questions: a.questions.length,
        done,
      };
    }),
    ...assigned
      .filter((t) => !startedIds.has(t._id.toString()))
      .map((t) => ({
        id: t._id.toString(),
        title: t.title,
        subject: t.subject,
        due: dueLabel(dueDate(t._id.toString())),
        progress: 0,
        questions: t.questionCount,
        done: 0,
      })),
  ];

  res.json({
    student: {
      firstName: student.firstName,
      subtitle: [formatLongDay(new Date()), student.yearLevel ? `Grade ${student.yearLevel}` : null, (await currentSchool())?.name].filter(Boolean).join(" · "),
    },
    stats: {
      active: activeAssessments.length,
      completed: released.length,
      averageScore: average(released.map((a) => a.result!.percent)),
      badges: await AchievementModel.countDocuments({ student: student._id }),
    },
    skills: SKILLS.map((skill) => ({
      key: skill.key,
      name: skill.label,
      short: SKILL_SHORT[skill.key],
      score: totals[skill.key].percent,
      assessed: totals[skill.key].assessed,
      coins: coins.get(skill.key) ?? 0,
      trend: signed(trends[skill.key]),
    })),
    activeAssessments,
    completedAssessments: [...released].reverse().slice(0, 5).map((a) => ({
      id: a._id.toString(),
      title: templates.get(a.template.toString())?.title ?? "Assessment",
      subject: templates.get(a.template.toString())?.subject ?? "",
      date: formatDate(a.releasedAt),
      score: a.result!.percent,
      grade: a.result!.grade ?? "",
    })),
  });
});

studentRoutes.get("/me/wallet", requireAuth(), requireRole("student"), async (req, res) => {
  const student = currentUser(req);
  const released = await releasedAttempts(student._id);
  const totals = skillTotals(released);
  const coins = new Map((await walletBalances(student._id)).map((b) => [b.skill, b.coins]));
  const events = await WalletEventModel.find({ student: student._id }).sort({ createdAt: 1 }).lean();
  const achievements = await AchievementModel.find({ student: student._id }).sort({ awardedAt: -1 }).lean();

  // Coins held at the end of each month, for the bar chart.
  const monthly = new Map<string, number>();
  let running = 0;
  for (const event of events) {
    running += event.type === "issued" ? event.coins : -event.coins;
    monthly.set(event.createdAt.toLocaleDateString("en-AU", { month: "short", year: "2-digit" }), running);
  }
  // An achievement counts as verified once every coin from its evidence is committed on the ledger.
  const committedAttempt = (attemptId?: Types.ObjectId | null) => {
    const related = events.filter((e) => attemptId && e.sourceAttempt?.equals(attemptId));
    return related.length > 0 && related.every((e) => e.ledger?.status === "committed");
  };
  const assessedLevels = SKILLS.filter((s) => totals[s.key].assessed).map((s) => skillLevel(totals[s.key].percent));

  res.json({
    student: { name: `${student.firstName} ${student.lastName}`, grade: `Grade ${student.yearLevel}`, walletId: student.walletId },
    stats: {
      assessments: released.length,
      badges: achievements.length,
      levelAverage: assessedLevels.length ? (assessedLevels.reduce((a, b) => a + b, 0) / assessedLevels.length).toFixed(1) : "0",
    },
    skills: SKILLS.map((skill) => ({
      key: skill.key,
      name: skill.label,
      coins: coins.get(skill.key) ?? 0,
      level: totals[skill.key].assessed ? skillLevel(totals[skill.key].percent) : 0,
      maxLevel: 5,
      progress: totals[skill.key].percent,
      assessed: totals[skill.key].assessed,
    })),
    achievements: achievements.map((a) => ({
      id: a._id.toString(),
      code: a.code,
      title: a.title,
      desc: a.description ?? "",
      date: formatDate(a.awardedAt),
      verified: committedAttempt(a.evidence),
    })),
    coinHistory: [...monthly].slice(-6).map(([month, total]) => ({ month: month.split(" ")[0], coins: total })),
    ledger: {
      committed: events.filter((e) => e.ledger?.status === "committed").length,
      total: events.length,
    },
  });
});

/** The student's latest released result, or ?attempt=<id>. */
studentRoutes.get("/me/results/latest", requireAuth(), requireRole("student"), async (req, res) => {
  const student = currentUser(req);
  const requested = typeof req.query.attempt === "string" && Types.ObjectId.isValid(req.query.attempt) ? new Types.ObjectId(req.query.attempt) : null;
  const attempt = await AssessmentAttemptModel.findOne({ student: student._id, status: "released", ...(requested ? { _id: requested } : {}) }).sort({ releasedAt: -1 });
  if (!attempt?.result) throw new ApiError(404, "no_results", "You don't have any released results yet. They appear here once your teacher releases them.");
  const template = await AssessmentTemplateModel.findById(attempt.template);
  const classmates = await AssessmentAttemptModel.find({ template: attempt.template, status: "released" }, { result: 1 }).lean();
  const history = await AssessmentAttemptModel.find({ student: student._id, status: "released" }, { template: 1, releasedAt: 1 }).sort({ releasedAt: -1 }).lean();
  const historyTemplates = await templateLookup(history.map((a) => a.template));
  const minutes = attempt.submittedAt ? Math.round((attempt.submittedAt.getTime() - attempt.startedAt.getTime()) / 60_000) : 0;

  res.json({
    title: template?.title ?? "Assessment",
    subtitle: `Completed ${formatDate(attempt.releasedAt)} · ${template?.subject ?? ""} · Grade ${student.yearLevel}`,
    totalScore: attempt.result.percent,
    classAvg: average(classmates.map((a) => a.result?.percent ?? 0)),
    grade: attempt.result.grade ?? "",
    attempts: history.map((a) => ({ id: a._id.toString(), title: historyTemplates.get(a.template.toString())?.title ?? "Assessment", date: formatDate(a.releasedAt) })),
    attemptId: attempt._id.toString(),
    feedback: attempt.result.feedback ?? "",
    timeTaken: minutes < 1 ? "Under 1 min" : `${minutes} min`,
    timeRemaining: `${Math.max(0, (template?.durationMinutes ?? minutes) - minutes)} min remaining`,
    coinsEarned: attempt.result.coinsAwarded,
    skillResults: attempt.result.skillScores.map((s) => {
      const others = classmates.flatMap((a) => a.result?.skillScores.filter((x) => x.skill === s.skill) ?? []);
      return {
        key: s.skill,
        skill: SKILL_SHORT[s.skill],
        name: SKILLS.find((k) => k.key === s.skill)?.label ?? s.skill,
        score: s.percent,
        points: `${s.score}/${s.maxScore}`,
        max: 100,
        level: levelLabel(s.percent),
        classAvg: others.length > 1 ? average(others.map((x) => x.percent)) : null,
      };
    }),
    classCount: classmates.length,
    questionBreakdown: attempt.questions.map((q, i) => {
      const score = attempt.responses.find((r) => r.item.equals(q.item))?.pointsAwarded ?? 0;
      return {
        q: `Q${i + 1}`,
        skill: SKILLS.find((k) => k.key === q.skill)?.label ?? q.skill,
        complexity: q.complexity,
        score,
        max: q.maxPoints,
        coins: questionCoins(q.complexity, score, q.maxPoints),
      };
    }),
  });
});

/**
 * Individual Results. Teachers need the student's consent and must teach them;
 * admins can see every student. Every view, allowed or not, goes in the audit
 * log, which the student can see.
 */
studentRoutes.get("/students/:walletId/profile", requireAuth(), requireRole("teacher", "admin"), async (req, res) => {
  const student = await findStudent(String(req.params.walletId));
  const viewer = currentUser(req);
  const name = `${student.firstName} ${student.lastName}`;
  let denied: string | null = null;
  if (viewer.role === "teacher") {
    if (!(await teachesStudent(viewer._id, student._id))) denied = "not in your classes";
    else if (!(await hasConsent(student._id, viewer._id, "individual_results"))) denied = "no consent";
  }
  await appendAuditLog({
    actor: viewer._id,
    actorRole: viewer.role,
    action: "results.view",
    subjectStudent: student._id,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: denied ? "denied" : "success",
    details: { label: `${name}: individual results`, ...(denied ? { reason: denied } : {}) },
  });
  if (denied === "not in your classes") throw new ApiError(403, "forbidden", `${name} isn't in any of your classes.`);
  if (denied) throw new ApiError(403, "consent_required", `${name} hasn't given consent for teachers to see their individual results.`);

  const released = await releasedAttempts(student._id);
  const all = await AssessmentAttemptModel.find({ student: student._id }).sort({ startedAt: -1 });
  const templates = await templateLookup(all.map((a) => a.template));
  const totals = skillTotals(released);
  const classes = await ClassGroupModel.find({ students: student._id, ...(viewer.role === "teacher" ? { teachers: viewer._id } : {}) }).lean();
  const classmates = [...new Set(classes.flatMap((c) => c.students.map(String)))];
  const classAverages = await groupSkillAverages(classmates);
  const assessed = SKILLS.filter((s) => totals[s.key].assessed);
  const ranked = [...assessed].sort((a, b) => totals[b.key].percent - totals[a.key].percent);
  const overall = average(released.map((a) => a.result!.percent));
  const previous = average(released.slice(0, -1).map((a) => a.result!.percent));
  const notes = await TeacherNoteModel.find({ student: student._id }).sort({ createdAt: -1 }).lean();
  const authors = new Map(
    (await UserModel.find({ _id: { $in: notes.map((n) => n.author) } }, { firstName: 1, lastName: 1 }).lean()).map((u) => [
      u._id.toString(),
      `${u.firstName} ${u.lastName}`,
    ]),
  );

  res.json({
    student: {
      name,
      id: student.walletId,
      grade: `Grade ${student.yearLevel}`,
      avatar: initials(name),
      overall,
      trend: released.length > 1 ? `${signed(overall - previous)}% since last result` : "First results this term",
      topSkill: ranked[0] ? ranked[0].label : "-",
      focusArea: ranked.at(-1) ? ranked.at(-1)!.label : "-",
      assessments: all.map((a) => ({
        title: templates.get(a.template.toString())?.title ?? "Assessment",
        subject: templates.get(a.template.toString())?.subject ?? "",
        date: formatShortDate(a.releasedAt ?? a.startedAt),
        score: a.result?.percent ?? 0,
        status: a.status === "released" ? "Graded" : a.status === "in_progress" ? "In Progress" : "Awaiting release",
      })),
      skills: SKILLS.map((skill) => ({
        name: skill.label,
        short: SKILL_SHORT[skill.key],
        score: totals[skill.key].percent,
        assessed: totals[skill.key].assessed,
        level: totals[skill.key].assessed ? skillLevel(totals[skill.key].percent) : 0,
        classAvg: classAverages[skill.key],
      })),
      notes: notes.map((n) => ({
        date: formatShortDate(n.createdAt),
        teacher: authors.get(n.author.toString()) ?? "Teacher",
        note: n.body,
      })),
    },
  });
});

/** POST /api/students/:walletId/notes { body }: needs the same access as viewing. */
studentRoutes.post("/students/:walletId/notes", requireAuth(), requireRole("teacher", "admin"), async (req, res) => {
  const student = await findStudent(String(req.params.walletId));
  const viewer = currentUser(req);
  if (viewer.role === "teacher") {
    if (!(await teachesStudent(viewer._id, student._id))) throw new ApiError(403, "forbidden", "This student isn't in any of your classes.");
    if (!(await hasConsent(student._id, viewer._id, "individual_results"))) throw new ApiError(403, "consent_required", "This student hasn't given you consent.");
  }
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (!body) throw new ApiError(400, "empty_note", "Write a note first");
  await TeacherNoteModel.create({ student: student._id, author: viewer._id, body: body.slice(0, 2000) });
  await appendAuditLog({
    actor: viewer._id,
    actorRole: viewer.role,
    action: "note.create",
    subjectStudent: student._id,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: "success",
    details: { label: `${student.firstName} ${student.lastName}: note added` },
  });
  res.status(201).json({ ok: true });
});

// Sharing: consent for teachers and verification links.
const studentOnly = [requireAuth(), requireRole("student")];

function objectId(value: unknown, what = "ID"): Types.ObjectId {
  if (typeof value !== "string" || !Types.ObjectId.isValid(value)) throw new ApiError(400, "invalid_id", `That ${what} isn't valid`);
  return new Types.ObjectId(value);
}

function log(req: Request, user: UserDocument, action: string, label: string) {
  return appendAuditLog({
    actor: user._id,
    actorRole: user.role,
    action,
    subjectStudent: user._id,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: "success",
    details: { label },
  });
}

/** GET /api/me/consents: the student's teachers and what each may see. */
studentRoutes.get("/me/consents", ...studentOnly, async (req, res) => {
  const me = currentUser(req);
  const classes = await ClassGroupModel.find({ students: me._id, archived: false }, { name: 1, teachers: 1 }).lean();
  const teacherIds = [...new Set(classes.flatMap((c) => c.teachers.map(String)))];
  const teachers = await UserModel.find({ _id: { $in: teacherIds }, status: "active" }, { firstName: 1, lastName: 1, email: 1 }).lean();
  const consents = await ConsentModel.find({ student: me._id }).sort({ createdAt: -1 }).lean();
  res.json({
    teachers: teachers.map((t) => {
      const active = consents.find((c) => c.grantee.equals(t._id) && c.active && c.scope === "individual_results");
      return {
        id: t._id.toString(),
        name: `${t.firstName} ${t.lastName}`,
        email: t.email,
        classes: classes.filter((c) => c.teachers.some((id) => id.equals(t._id))).map((c) => c.name),
        consent: active ? { id: active._id.toString(), grantedAt: formatDate(active.grantedAt) } : null,
      };
    }),
    history: consents.map((c) => ({
      id: c._id.toString(),
      teacher: teachers.find((t) => t._id.equals(c.grantee)) ? `${teachers.find((t) => t._id.equals(c.grantee))!.firstName} ${teachers.find((t) => t._id.equals(c.grantee))!.lastName}` : "Former teacher",
      active: c.active,
      grantedAt: formatDate(c.grantedAt),
      revokedAt: c.revokedAt ? formatDate(c.revokedAt) : null,
    })),
  });
});

/** POST /api/me/consents { teacherId }: let a teacher see your individual results. */
studentRoutes.post("/me/consents", ...studentOnly, async (req, res) => {
  const me = currentUser(req);
  const teacherId = objectId(req.body?.teacherId, "teacher");
  const teachesMe = await ClassGroupModel.exists({ students: me._id, teachers: teacherId, archived: false });
  if (!teachesMe) throw new ApiError(400, "not_your_teacher", "You can only give consent to your own teachers");
  const existing = await ConsentModel.findOne({ student: me._id, grantee: teacherId, scope: "individual_results", active: true });
  if (!existing) await ConsentModel.create({ student: me._id, grantee: teacherId, scope: "individual_results" });
  const teacher = await UserModel.findById(teacherId, { firstName: 1, lastName: 1 }).lean();
  await log(req, me, "consent.grant", `Consent given to ${teacher?.firstName} ${teacher?.lastName}`);
  res.status(201).json({ ok: true });
});

/** DELETE /api/me/consents/:consentId: withdraw consent (kept in history). */
studentRoutes.delete("/me/consents/:consentId", ...studentOnly, async (req, res) => {
  const me = currentUser(req);
  const consent = await ConsentModel.findOne({ _id: objectId(req.params.consentId, "consent"), student: me._id, active: true });
  if (!consent) throw new ApiError(404, "consent_not_found", "That consent isn't active");
  consent.active = false;
  consent.revokedAt = new Date();
  await consent.save();
  const teacher = await UserModel.findById(consent.grantee, { firstName: 1, lastName: 1 }).lean();
  await log(req, me, "consent.revoke", `Consent withdrawn from ${teacher?.firstName} ${teacher?.lastName}`);
  res.json({ ok: true });
});

/** GET /api/me/verification-links */
studentRoutes.get("/me/verification-links", ...studentOnly, async (req, res) => {
  const me = currentUser(req);
  const links = await VerificationLinkModel.find({ student: me._id }).sort({ createdAt: -1 }).lean();
  const key = await UserModel.findById(me._id, { "walletKey.fingerprint": 1 }).lean();
  const now = new Date();
  res.json({
    keyFingerprint: key?.walletKey?.fingerprint ?? null,
    links: links.map((l) => ({
      id: l._id.toString(),
      label: l.label ?? "",
      skills: l.disclosedSkills.map((s) => skillLabel(s as SkillKey)),
      includeAchievements: Boolean(l.includeAchievements),
      created: formatDate(l.createdAt),
      expires: l.expiresAt ? formatDate(l.expiresAt) : null,
      status: l.revokedAt ? "revoked" : l.expiresAt && l.expiresAt < now ? "expired" : "active",
      views: l.viewCount ?? 0,
      lastViewed: l.lastViewedAt ? formatDate(l.lastViewedAt) : null,
    })),
  });
});

/** POST /api/me/verification-links { label, skills[], includeAchievements, expiresInDays } */
studentRoutes.post("/me/verification-links", ...studentOnly, async (req, res) => {
  const me = currentUser(req);
  const skills = Array.isArray(req.body?.skills) ? req.body.skills.filter((s: unknown): s is SkillKey => SKILL_KEYS.includes(s as SkillKey)) : [];
  if (skills.length === 0) throw new ApiError(400, "no_skills", "Choose at least one skill to share");
  const days = Number(req.body?.expiresInDays ?? 30);
  if (!Number.isFinite(days) || days < 1 || days > 365) throw new ApiError(400, "invalid_expiry", "Links can last from 1 to 365 days");
  await ensureWalletKey(me._id); // links are signed with it when an employer opens them
  const { link, code } = await createVerificationLink({
    student: me._id,
    disclosedSkills: skills,
    includeAchievements: Boolean(req.body?.includeAchievements),
    label: typeof req.body?.label === "string" ? req.body.label.slice(0, 200) : undefined,
    expiresAt: new Date(Date.now() + days * 86_400_000),
  });
  await log(req, me, "verification.create", `Shared ${skills.length} skill${skills.length === 1 ? "" : "s"}${link.label ? ` (${link.label})` : ""}`);
  res.status(201).json({ id: link._id.toString(), code });
});

/** POST /api/me/verification-links/:linkId/revoke */
studentRoutes.post("/me/verification-links/:linkId/revoke", ...studentOnly, async (req, res) => {
  const me = currentUser(req);
  const result = await VerificationLinkModel.updateOne(
    { _id: objectId(req.params.linkId, "link"), student: me._id, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
  );
  if (result.matchedCount === 0) throw new ApiError(404, "link_not_found", "That link isn't active");
  await log(req, me, "verification.revoke", "Revoked a verification link");
  res.json({ ok: true });
});
