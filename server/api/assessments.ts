// Students sitting assessments: what is assigned, starting, autosave and submitting.
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { skillLabel, type SkillKey } from "../db/constants";
import {
  AssessmentAttemptModel,
  AssessmentItemModel,
  AssessmentTemplateModel,
  ClassGroupModel,
  appendAuditLog,
  type AssessmentAttemptDocument,
  type UserDocument,
} from "../db/models";
import { currentUser, requireAuth, requireRole } from "../auth/session";
import { autoMark, buildPaper, computeResult, mulberry32, newSeed, seedNumber, shuffle } from "../assessment/engine";
import { ApiError } from "./data";
import { formatDate } from "./format";

export const assessmentRoutes = Router();
const student = [requireAuth(), requireRole("student")];

function objectId(value: unknown, what = "ID"): Types.ObjectId {
  if (typeof value !== "string" || !Types.ObjectId.isValid(value)) throw new ApiError(400, "invalid_id", `That ${what} isn't valid`);
  return new Types.ObjectId(value);
}

function log(req: Request, user: UserDocument, action: string, label: string, extra: Record<string, unknown> = {}) {
  return appendAuditLog({
    actor: user._id,
    actorRole: user.role,
    action,
    subjectStudent: user.role === "student" ? user._id : undefined,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: "success",
    details: { label, ...extra },
  });
}

/** Templates assigned to the student's classes, with due dates. */
async function assignedTemplates(studentId: Types.ObjectId) {
  const classes = await ClassGroupModel.find({ students: studentId, archived: false }, { _id: 1 }).lean();
  const classIds = classes.map((c) => c._id);
  const templates = await AssessmentTemplateModel.find({ status: "published", "assignments.classGroup": { $in: classIds } });
  return templates.map((t) => {
    const assignment = t.assignments.find((a) => classIds.some((id) => id.equals(a.classGroup)));
    return { template: t, classGroup: assignment!.classGroup, dueAt: assignment?.dueAt ?? null };
  });
}

/** Submits an attempt whose time ran out, so it can't be left open forever. */
async function closeIfExpired(attempt: AssessmentAttemptDocument) {
  if (attempt.status === "in_progress" && attempt.endsAt && attempt.endsAt.getTime() + 30_000 < Date.now()) {
    await submit(attempt, true);
  }
}

async function submit(attempt: AssessmentAttemptDocument, timedOut = false) {
  attempt.status = "submitted";
  attempt.submittedAt = timedOut && attempt.endsAt ? attempt.endsAt : new Date();
  if (await autoMark(attempt)) {
    // All multiple choice, so it's already marked and only needs releasing.
    attempt.set("result", computeResult(attempt));
    attempt.status = "marked";
    attempt.markedAt = new Date();
  }
  await attempt.save();
}

/** GET /api/me/assessments: everything assigned to the student, and where they're up to. */
assessmentRoutes.get("/me/assessments", ...student, async (req, res) => {
  const me = currentUser(req);
  const assigned = await assignedTemplates(me._id);
  const attempts = await AssessmentAttemptModel.find({ student: me._id }).sort({ createdAt: -1 });
  for (const a of attempts) await closeIfExpired(a);
  res.json({
    assessments: assigned.map(({ template, dueAt }) => {
      const attempt = attempts.find((a) => a.template.equals(template._id));
      return {
        templateId: template._id.toString(),
        title: template.title,
        subject: template.subject,
        description: template.description ?? "",
        durationMinutes: template.durationMinutes,
        questions: template.questionCount,
        skills: template.skills.map((s) => skillLabel(s as SkillKey)),
        due: dueAt ? formatDate(dueAt) : null,
        overdue: Boolean(dueAt && dueAt < new Date() && !attempt),
        status: attempt?.status ?? "not_started",
        attemptId: attempt?._id.toString() ?? null,
        percent: attempt?.status === "released" ? attempt.result?.percent ?? null : null,
      };
    }),
  });
});

/** POST /api/me/assessments/:templateId/start: starts (or resumes) an attempt. */
assessmentRoutes.post("/me/assessments/:templateId/start", ...student, async (req, res) => {
  const me = currentUser(req);
  const templateId = objectId(req.params.templateId, "assessment");
  const assignment = (await assignedTemplates(me._id)).find((a) => a.template._id.equals(templateId));
  if (!assignment) throw new ApiError(404, "not_assigned", "This assessment hasn't been assigned to you");

  const existing = await AssessmentAttemptModel.findOne({ student: me._id, template: templateId }).sort({ createdAt: -1 });
  if (existing) {
    await closeIfExpired(existing);
    if (existing.status !== "in_progress") throw new ApiError(409, "already_submitted", "You've already submitted this assessment");
    res.json({ attemptId: existing._id.toString() });
    return;
  }

  const seed = newSeed();
  const questions = await buildPaper(assignment.template, seed);
  const now = new Date();
  try {
    const attempt = await AssessmentAttemptModel.create({
      template: templateId,
      student: me._id,
      classGroup: assignment.classGroup,
      seed,
      questions,
      responses: questions.map((q) => ({ item: q.item })),
      startedAt: now,
      endsAt: new Date(now.getTime() + assignment.template.durationMinutes * 60_000),
    });
    await log(req, me, "assessment.start", `Started ${assignment.template.title}`, { attempt: attempt._id.toString() });
    res.status(201).json({ attemptId: attempt._id.toString() });
  } catch (error) {
    // Two tabs pressed Start at once: use the attempt the other one made.
    if ((error as { code?: number }).code !== 11000) throw error;
    const attempt = await AssessmentAttemptModel.findOne({ student: me._id, template: templateId, status: "in_progress" });
    res.json({ attemptId: attempt!._id.toString() });
  }
});

async function myAttempt(req: Request) {
  const attempt = await AssessmentAttemptModel.findOne({ _id: objectId(req.params.attemptId, "attempt"), student: currentUser(req)._id });
  if (!attempt) throw new ApiError(404, "attempt_not_found", "Assessment attempt not found");
  return attempt;
}

/** GET /api/me/attempts/:attemptId: the paper (without answers) and saved responses. */
assessmentRoutes.get("/me/attempts/:attemptId", ...student, async (req, res) => {
  const attempt = await myAttempt(req);
  await closeIfExpired(attempt);
  const template = await AssessmentTemplateModel.findById(attempt.template, { title: 1, subject: 1, durationMinutes: 1 }).lean();
  const items = await AssessmentItemModel.find({ _id: { $in: attempt.questions.map((q) => q.item) } }, { prompt: 1, options: 1, type: 1 }).lean();
  const byId = new Map(items.map((i) => [i._id.toString(), i]));
  res.json({
    attemptId: attempt._id.toString(),
    title: template?.title ?? "Assessment",
    subject: template?.subject ?? "",
    status: attempt.status,
    endsAt: attempt.endsAt?.toISOString() ?? null,
    serverTime: new Date().toISOString(),
    questions: attempt.questions.map((q, index) => {
      const item = byId.get(q.item.toString());
      const response = attempt.responses.find((r) => r.item.equals(q.item));
      return {
        number: index + 1,
        itemId: q.item.toString(),
        skill: skillLabel(q.skill as SkillKey),
        type: item?.type ?? "multiple_choice",
        prompt: item?.prompt ?? "(This question is no longer available)",
        // Each student sees the options in their own order, the same on every reload. Keys don't change, so marking doesn't either.
        options: shuffle(item?.options ?? [], mulberry32(seedNumber(attempt.seed, `options-${q.item.toString()}`))).map((o) => ({ key: o.key, text: o.text })),
        points: q.maxPoints,
        answer: response?.answer ?? "",
        flagged: Boolean(response?.flagged),
      };
    }),
  });
});

/** PUT /api/me/attempts/:attemptId/responses { itemId, answer?, flagged? }: autosave. */
assessmentRoutes.put("/me/attempts/:attemptId/responses", ...student, async (req, res) => {
  const attempt = await myAttempt(req);
  await closeIfExpired(attempt);
  if (attempt.status !== "in_progress") throw new ApiError(409, "attempt_closed", "This assessment has been submitted, so answers can't be changed");
  const itemId = objectId(req.body?.itemId, "question");
  const question = attempt.questions.find((q) => q.item.equals(itemId));
  if (!question) throw new ApiError(400, "not_on_paper", "That question isn't on your paper");
  let response = attempt.responses.find((r) => r.item.equals(itemId));
  if (!response) {
    attempt.responses.push({ item: itemId });
    response = attempt.responses[attempt.responses.length - 1];
  }
  if (typeof req.body?.answer === "string") {
    if (req.body.answer.length > 10_000) throw new ApiError(400, "too_long", "Answers can be at most 10,000 characters");
    response.answer = req.body.answer;
    response.answeredAt = new Date();
  }
  if (typeof req.body?.flagged === "boolean") response.flagged = req.body.flagged;
  attempt.lastSavedAt = new Date();
  await attempt.save();
  res.json({ savedAt: attempt.lastSavedAt.toISOString() });
});

/** POST /api/me/attempts/:attemptId/submit */
assessmentRoutes.post("/me/attempts/:attemptId/submit", ...student, async (req, res) => {
  const me = currentUser(req);
  const attempt = await myAttempt(req);
  if (attempt.status === "in_progress") {
    await submit(attempt);
    await log(req, me, "assessment.submit", "Submitted an assessment", { attempt: attempt._id.toString() });
  }
  res.json({ status: attempt.status });
});
