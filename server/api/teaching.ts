// Mounted at /api/teaching: the question bank, templates, marking and releasing results.
import { Router, type Request } from "express";
import { Types } from "mongoose";
import {
  DIFFICULTY_LEVELS,
  ITEM_STATUSES,
  ITEM_TYPES,
  MAX_COMPLEXITY,
  MIN_COMPLEXITY,
  SKILL_KEYS,
  skillLabel,
  type SkillKey,
} from "../db/constants";
import {
  AssessmentAttemptModel,
  AssessmentItemModel,
  AssessmentTemplateModel,
  ClassGroupModel,
  UserModel,
  appendAuditLog,
  currentSchool,
  type AssessmentTemplateDocument,
  type UserDocument,
} from "../db/models";
import { currentUser, isAdminLike, requireAuth, requireRole } from "../auth/session";
import { blueprintAvailability, buildPaper, computeResult, newSeed } from "../assessment/engine";
import { issueRewards, syncLedgerSoon } from "../assessment/coins";
import { ApiError } from "./data";
import { draftFeedback, suggestMarks } from "../ai/marking-agent";
import { aiMode, aiStatus, describeAiError } from "../ai/provider";
import { rateLimit } from "../auth/rate-limit";
import { agoLabel, average, capitalize, formatDate, formatTimestamp, skillName } from "./format";

export const teachingRoutes = Router();
const staff = [requireAuth(), requireRole("teacher", "admin")];

function objectId(value: unknown, what = "ID"): Types.ObjectId {
  if (typeof value !== "string" || !Types.ObjectId.isValid(value)) throw new ApiError(400, "invalid_id", `That ${what} isn't valid`);
  return new Types.ObjectId(value);
}

function text(value: unknown, field: string, { required = false, max = 5000 } = {}): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ApiError(400, "missing_field", `${field} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new ApiError(400, "invalid_field", `${field} must be text`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new ApiError(400, "missing_field", `${field} is required`);
  if (trimmed.length > max) throw new ApiError(400, "too_long", `${field} can be at most ${max} characters`);
  return trimmed;
}

function int(value: unknown, field: string, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError(400, "invalid_field", `${field} must be a whole number from ${min} to ${max}`);
  return n;
}

function skill(value: unknown): SkillKey {
  if (!SKILL_KEYS.includes(value as SkillKey)) throw new ApiError(400, "invalid_skill", "Choose one of the seven skills");
  return value as SkillKey;
}

function audit(req: Request, user: UserDocument, action: string, label: string, extra: { subjectStudent?: Types.ObjectId; details?: Record<string, unknown>; resource?: { type: string; id?: string } } = {}) {
  return appendAuditLog({
    actor: user._id,
    actorRole: user.role,
    action,
    resource: extra.resource,
    subjectStudent: extra.subjectStudent,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    status: "success",
    details: { label, ...extra.details },
  });
}

const names = async (ids: (Types.ObjectId | null | undefined)[]) =>
  new Map(
    (await UserModel.find({ _id: { $in: ids.filter(Boolean) } }, { firstName: 1, lastName: 1 }).lean()).map((u) => [u._id.toString(), `${u.firstName} ${u.lastName}`]),
  );

/** GET /items?status=&subject=&skill=&q= */
teachingRoutes.get("/items", ...staff, async (req, res) => {
  const filter: Record<string, unknown> = {};
  if (typeof req.query.status === "string" && ITEM_STATUSES.includes(req.query.status as never)) filter.status = req.query.status;
  else filter.status = { $ne: "retired" };
  if (typeof req.query.subject === "string" && req.query.subject) filter.subject = req.query.subject;
  if (typeof req.query.skill === "string" && SKILL_KEYS.includes(req.query.skill as SkillKey)) filter.skill = req.query.skill;
  if (typeof req.query.q === "string" && req.query.q.trim()) {
    filter.prompt = { $regex: req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  }
  const items = await AssessmentItemModel.find(filter).select("+answer").sort({ updatedAt: -1 }).limit(500).lean();
  const used = new Set((await AssessmentAttemptModel.distinct("questions.item", { "questions.item": { $in: items.map((i) => i._id) } })).map(String));
  const people = await names(items.flatMap((i) => [i.createdBy, i.review?.reviewedBy]));
  const subjects = await AssessmentItemModel.distinct("subject");
  const counts = await AssessmentItemModel.aggregate<{ _id: string; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }]);
  res.json({
    subjects: subjects.sort(),
    counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
    items: items.map((i) => ({
      id: i._id.toString(),
      subject: i.subject,
      skill: i.skill,
      skillLabel: skillLabel(i.skill as SkillKey),
      complexity: i.complexity,
      type: i.type,
      prompt: i.prompt,
      options: i.options.map((o) => ({ key: o.key, text: o.text })),
      answer: { correctOption: i.answer?.correctOption ?? "", modelAnswer: i.answer?.modelAnswer ?? "", rubric: i.answer?.rubric ?? "" },
      points: i.points ?? 1,
      source: i.source,
      status: i.status,
      createdBy: i.createdBy ? people.get(i.createdBy.toString()) ?? "" : "",
      reviewedBy: i.review?.reviewedBy ? people.get(i.review.reviewedBy.toString()) ?? "" : "",
      reviewComments: i.review?.comments ?? "",
      ai: i.source === "ai" ? { model: i.generation?.model ?? null, passed: i.generation?.validation?.passed ?? null, notes: i.generation?.validation?.notes ?? "" } : null,
      updated: formatDate(i.updatedAt),
      inUse: used.has(i._id.toString()),
    })),
  });
});

function itemFields(body: Record<string, unknown>) {
  const type = body.type;
  if (!ITEM_TYPES.includes(type as never)) throw new ApiError(400, "invalid_type", "Choose multiple choice or short response");
  const options = type === "multiple_choice"
    ? (Array.isArray(body.options) ? body.options : [])
        .map((o: { text?: unknown }, index: number) => ({ key: String.fromCharCode(65 + index), text: text(o?.text, `Option ${String.fromCharCode(65 + index)}`, { max: 1000 }) ?? "" }))
        .filter((o) => o.text)
    : [];
  const answer = (body.answer ?? {}) as Record<string, unknown>;
  if (type === "multiple_choice") {
    if (options.length < 2) throw new ApiError(400, "invalid_options", "Multiple-choice questions need at least two options");
    if (options.length > 8) throw new ApiError(400, "invalid_options", "Multiple-choice questions can have at most eight options");
    if (!options.some((o) => o.key === answer.correctOption)) throw new ApiError(400, "invalid_answer", "Mark which option is correct");
  }
  return {
    subject: text(body.subject, "Subject", { required: true, max: 80 })!,
    skill: skill(body.skill),
    complexity: int(body.complexity, "Complexity", MIN_COMPLEXITY, MAX_COMPLEXITY),
    type: type as (typeof ITEM_TYPES)[number],
    prompt: text(body.prompt, "Question", { required: true, max: 5000 })!,
    options,
    points: int(body.points ?? 1, "Marks", 1, 20),
    answer: {
      correctOption: type === "multiple_choice" ? String(answer.correctOption) : undefined,
      modelAnswer: text(answer.modelAnswer, "Model answer"),
      rubric: text(answer.rubric, "Marking guide"),
    },
  };
}

/** Written answers are marked against a model answer or guide, so a question needs one before it goes on papers. */
function requireMarkingGuide(fields: ReturnType<typeof itemFields>) {
  if (fields.type === "short_response" && !fields.answer.modelAnswer && !fields.answer.rubric) {
    throw new ApiError(400, "invalid_answer", "Add a model answer or marking guide: written answers are marked against it");
  }
}

/** POST /items: a question written by staff. It can go on papers straight away. */
teachingRoutes.post("/items", ...staff, async (req, res) => {
  const me = currentUser(req);
  const fields = itemFields(req.body ?? {});
  requireMarkingGuide(fields);
  const item = await AssessmentItemModel.create({ ...fields, source: "teacher", status: "approved", createdBy: me._id });
  await audit(req, me, "item.create", `Question added (${item.subject}, ${skillLabel(item.skill as SkillKey)})`, { resource: { type: "item", id: item._id.toString() } });
  res.status(201).json({ id: item._id.toString(), status: item.status });
});

/** PUT /items/:id. Questions already used in a paper can't change; retire and replace them instead. */
teachingRoutes.put("/items/:id", ...staff, async (req, res) => {
  const me = currentUser(req);
  const item = await AssessmentItemModel.findById(objectId(req.params.id, "question")).select("+answer");
  if (!item) throw new ApiError(404, "item_not_found", "Question not found");
  if (await AssessmentAttemptModel.exists({ "questions.item": item._id })) {
    throw new ApiError(409, "item_in_use", "Students have already answered this question, so it can't be edited. Retire it and add a new one instead.");
  }
  // An AI question a teacher hasn't approved yet still needs approving; anything else stays usable.
  const fields = itemFields(req.body ?? {});
  const status = item.source === "ai" && item.status !== "approved" ? "pending_review" : "approved";
  if (status === "approved") requireMarkingGuide(fields);
  item.set({ ...fields, status, review: status === "approved" ? item.review : undefined });
  await item.save();
  await audit(req, me, "item.update", status === "approved" ? "Question edited" : "AI question edited (still needs approving)", { resource: { type: "item", id: item._id.toString() } });
  res.json({ ok: true, status });
});

/** POST /items/:id/review { decision: "approve" | "reject", comments } */
teachingRoutes.post("/items/:id/review", ...staff, async (req, res) => {
  const me = currentUser(req);
  const item = await AssessmentItemModel.findById(objectId(req.params.id, "question")).select("+answer");
  if (!item) throw new ApiError(404, "item_not_found", "Question not found");
  const decision = req.body?.decision;
  if (decision !== "approve" && decision !== "reject") throw new ApiError(400, "invalid_decision", "Approve or reject the question");
  if (item.status === "retired") throw new ApiError(409, "item_retired", "This question has been retired");
  if (decision === "approve" && item.type === "multiple_choice" && !item.answer?.correctOption) {
    throw new ApiError(400, "invalid_answer", "Set the correct option before approving");
  }
  if (decision === "approve" && item.type === "short_response" && !item.answer?.modelAnswer && !item.answer?.rubric) {
    throw new ApiError(400, "invalid_answer", "Add a model answer or marking guide before approving: written answers are marked against it");
  }
  item.status = decision === "approve" ? "approved" : "rejected";
  item.review = { reviewedBy: me._id, reviewedAt: new Date(), comments: text(req.body?.comments, "Comments", { max: 2000 }) };
  await item.save();
  await audit(req, me, `item.${decision}`, `Question ${decision === "approve" ? "approved" : "rejected"}`, { resource: { type: "item", id: item._id.toString() } });
  res.json({ ok: true });
});

/** POST /items/:id/retire: keeps it for past papers, leaves it off new ones. */
teachingRoutes.post("/items/:id/retire", ...staff, async (req, res) => {
  const me = currentUser(req);
  const result = await AssessmentItemModel.updateOne({ _id: objectId(req.params.id, "question") }, { $set: { status: "retired" } });
  if (result.matchedCount === 0) throw new ApiError(404, "item_not_found", "Question not found");
  await audit(req, me, "item.retire", "Question retired", { resource: { type: "item", id: String(req.params.id) } });
  res.json({ ok: true });
});

async function editableTemplate(req: Request): Promise<AssessmentTemplateDocument> {
  const me = currentUser(req);
  const template = await AssessmentTemplateModel.findById(objectId(req.params.id, "template"));
  if (!template) throw new ApiError(404, "template_not_found", "Assessment template not found");
  if (!isAdminLike(me) && !template.createdBy.equals(me._id)) {
    throw new ApiError(403, "forbidden", "Only the teacher who created this template (or an administrator) can change it");
  }
  return template;
}

/** GET /templates: every template, with library stats. */
teachingRoutes.get("/templates", ...staff, async (_req, res) => {
  const templates = await AssessmentTemplateModel.find().sort({ createdAt: 1 });
  const attempts = await AssessmentAttemptModel.find({}, { template: 1, status: 1, startedAt: 1, releasedAt: 1, result: 1 }).lean();
  const weekAgo = Date.now() - 7 * 86_400_000;
  const released = attempts.filter((a) => a.status === "released");

  res.json({
    stats: {
      total: templates.length,
      drafts: templates.filter((t) => t.status === "draft").length,
      active: templates.filter((t) => t.status === "published").length,
      inProgress: attempts.filter((a) => a.status === "in_progress").length,
      completions: released.length,
      completionsThisWeek: released.filter((a) => (a.releasedAt?.getTime() ?? 0) > weekAgo).length,
      averageScore: average(released.map((a) => a.result?.percent ?? 0)),
    },
    templates: templates.map((t) => {
      const mine = attempts.filter((a) => a.template.equals(t._id));
      const lastUsed = mine.reduce<Date | null>((latest, a) => (!latest || a.startedAt > latest ? a.startedAt : latest), null);
      return {
        id: t._id.toString(),
        title: t.title,
        subject: t.subject,
        grade: t.yearLevels ? `Grade ${t.yearLevels.min}–${t.yearLevels.max}` : "",
        duration: `${t.durationMinutes} min`,
        questions: t.questionCount,
        skills: t.skills.map(skillName),
        difficulty: capitalize(t.difficulty),
        status: capitalize(t.status ?? "draft"),
        lastUsed: agoLabel(lastUsed),
        completions: mine.filter((a) => a.status === "released").length,
      };
    }),
  });
});

/** GET /templates/:id */
teachingRoutes.get("/templates/:id", ...staff, async (req, res) => {
  const me = currentUser(req);
  const template = await AssessmentTemplateModel.findById(objectId(req.params.id, "template"));
  if (!template) throw new ApiError(404, "template_not_found", "Assessment template not found");
  const classIds = template.assignments.map((a) => a.classGroup);
  const classes = await ClassGroupModel.find({ _id: { $in: classIds } }, { name: 1, students: 1 }).lean();
  const attempts = await AssessmentAttemptModel.find({ template: template._id }, { status: 1, classGroup: 1 }).lean();
  const myClasses = await ClassGroupModel.find(isAdminLike(me) ? { archived: false } : { teachers: me._id, archived: false }, { name: 1 }).sort({ name: 1 }).lean();
  const author = await names([template.createdBy]);
  res.json({
    id: template._id.toString(),
    title: template.title,
    description: template.description ?? "",
    subject: template.subject,
    yearLevels: { min: template.yearLevels?.min ?? 7, max: template.yearLevels?.max ?? 12 },
    curriculumCode: template.curriculumLink?.code ?? "",
    curriculumDescription: template.curriculumLink?.description ?? "",
    skills: template.skills,
    difficulty: template.difficulty,
    status: template.status,
    durationMinutes: template.durationMinutes,
    blueprint: await blueprintAvailability(template),
    createdBy: author.get(template.createdBy.toString()) ?? "",
    canEdit: isAdminLike(me) || template.createdBy.equals(me._id),
    locked: attempts.length > 0,
    assignments: template.assignments.map((a) => {
      const c = classes.find((x) => x._id.equals(a.classGroup));
      const mine = attempts.filter((x) => x.classGroup?.equals(a.classGroup));
      return {
        classId: a.classGroup.toString(),
        className: c?.name ?? "Deleted class",
        students: c?.students.length ?? 0,
        started: mine.length,
        submitted: mine.filter((x) => x.status !== "in_progress").length,
        due: a.dueAt ? a.dueAt.toISOString().slice(0, 10) : "",
      };
    }),
    classOptions: myClasses.map((c) => ({ id: c._id.toString(), name: c.name })),
  });
});

function templateFields(body: Record<string, unknown>) {
  const skills = [...new Set((Array.isArray(body.skills) ? body.skills : []).map(skill))];
  if (skills.length === 0) throw new ApiError(400, "no_skills", "Select at least one skill");
  const blueprint = (Array.isArray(body.blueprint) ? body.blueprint : []).map((row: Record<string, unknown>) => ({
    skill: skill(row?.skill),
    complexity: int(row?.complexity, "Complexity", MIN_COMPLEXITY, MAX_COMPLEXITY),
    count: int(row?.count, "Number of questions", 1, 50),
  }));
  const yl = (body.yearLevels ?? {}) as Record<string, unknown>;
  if (!DIFFICULTY_LEVELS.includes(body.difficulty as never)) throw new ApiError(400, "invalid_difficulty", "Choose a difficulty");
  return {
    title: text(body.title, "Title", { required: true, max: 200 })!,
    description: text(body.description, "Description", { max: 2000 }),
    subject: text(body.subject, "Subject", { required: true, max: 80 })!,
    yearLevels: { min: int(yl.min, "Lowest year level", 1, 12), max: int(yl.max, "Highest year level", 1, 12) },
    curriculumLink: { code: text(body.curriculumCode, "Curriculum code", { max: 50 }), description: text(body.curriculumDescription, "Curriculum description", { max: 500 }) },
    skills,
    difficulty: body.difficulty as (typeof DIFFICULTY_LEVELS)[number],
    durationMinutes: int(body.durationMinutes, "Duration", 1, 300),
    blueprint,
  };
}

/** POST /templates: a new draft. */
teachingRoutes.post("/templates", ...staff, async (req, res) => {
  const me = currentUser(req);
  const template = await AssessmentTemplateModel.create({ ...templateFields(req.body ?? {}), status: "draft", createdBy: me._id });
  await audit(req, me, "template.create", `Template created: ${template.title}`, { resource: { type: "template", id: template._id.toString() } });
  res.status(201).json({ id: template._id.toString() });
});

/** GET /templates/:id/preview: builds a paper without creating an attempt. */
teachingRoutes.get("/templates/:id/preview", ...staff, async (req, res) => {
  const template = await AssessmentTemplateModel.findById(objectId(req.params.id, "template"));

  if (!template) {
    throw new ApiError(404, "template_not_found", "Assessment template not found");
  }

  const questions = await buildPaper(template, newSeed());
  const items = await AssessmentItemModel.find(
    { _id: { $in: questions.map((q) => q.item) } },
    { prompt: 1, options: 1, type: 1 },
  ).lean();

  const byId = new Map(items.map((item) => [item._id.toString(), item]));

  res.json({
    attemptId: "demo",
    title: template.title,
    subject: template.subject,
    status: "in_progress",
    endsAt: null,
    serverTime: new Date().toISOString(),
    questions: questions.map((question, index) => {
      const item = byId.get(question.item.toString());

      return {
        number: index + 1,
        itemId: question.item.toString(),
        skill: skillLabel(question.skill),
        type: item?.type ?? "multiple_choice",
        prompt: item?.prompt ?? "(Question unavailable)",
        options: (item?.options ?? []).map((option) => ({
          key: option.key,
          text: option.text,
        })),
        points: question.maxPoints,
        answer: "",
        flagged: false,
      };
    }),
  });
});

/** PUT /templates/:id. Once students have started it, the questions can't change. */
teachingRoutes.put("/templates/:id", ...staff, async (req, res) => {
  const me = currentUser(req);
  const template = await editableTemplate(req);
  const fields = templateFields(req.body ?? {});
  if (await AssessmentAttemptModel.exists({ template: template._id })) {
    const sameBlueprint = JSON.stringify(fields.blueprint) === JSON.stringify(template.blueprint.map((r) => ({ skill: r.skill, complexity: r.complexity, count: r.count })));
    if (!sameBlueprint || fields.subject !== template.subject) {
      throw new ApiError(409, "template_in_use", "Students have already sat this assessment, so its subject and questions can't change. Duplicate it instead.");
    }
  }
  template.set(fields);
  await template.save();
  await audit(req, me, "template.update", `Template edited: ${template.title}`, { resource: { type: "template", id: template._id.toString() } });
  res.json({ ok: true });
});

/** DELETE /templates/:id: only an unused draft or archived template. */
teachingRoutes.delete("/templates/:id", ...staff, async (req, res) => {
  const me = currentUser(req);
  const template = await editableTemplate(req);

  if (template.status === "published") {
    throw new ApiError(409, "template_published", "Published assessments cannot be deleted. Archive the assessment first.");
  }

  if (await AssessmentAttemptModel.exists({ template: template._id })) {
    throw new ApiError(409, "template_has_attempts", "This assessment cannot be deleted because students have already started or submitted attempts.");
  }

  const templateId = template._id.toString();
  const title = template.title;

  await AssessmentTemplateModel.deleteOne({ _id: template._id });

  await audit(req, me, "template.delete", `Deleted assessment: ${title}`, {
    resource: { type: "template", id: templateId },
  });

  res.json({ ok: true });
});

/** POST /templates/:id/status { status: "published" | "draft" | "archived" } */
teachingRoutes.post("/templates/:id/status", ...staff, async (req, res) => {
  const me = currentUser(req);
  const template = await editableTemplate(req);
  const status = req.body?.status;
  if (!["published", "draft", "archived"].includes(status)) throw new ApiError(400, "invalid_status", "Unknown status");
  if (status === "published") {
    const short = (await blueprintAvailability(template)).filter((row) => row.available < row.count);
    if (template.blueprint.length === 0) throw new ApiError(400, "empty_blueprint", "Add at least one row of questions before publishing");
    if (short.length) {
      const row = short[0];
      throw new ApiError(409, "not_enough_items", `Not enough approved questions: ${skillLabel(row.skill as SkillKey)} at complexity ${row.complexity} needs ${row.count}, the item bank has ${row.available}.`);
    }
  }
  template.status = status;
  await template.save();
  await audit(req, me, `template.${status === "published" ? "publish" : status === "archived" ? "archive" : "unpublish"}`, `${template.title}: ${status}`, { resource: { type: "template", id: template._id.toString() } });
  res.json({ ok: true });
});

/** POST /templates/:id/duplicate: a draft copy, for changing a template students have used. */
teachingRoutes.post("/templates/:id/duplicate", ...staff, async (req, res) => {
  const me = currentUser(req);
  const source = await AssessmentTemplateModel.findById(objectId(req.params.id, "template")).lean();
  if (!source) throw new ApiError(404, "template_not_found", "Assessment template not found");
  if (!isAdminLike(me) && !source.createdBy.equals(me._id)) {
    throw new ApiError(403, "forbidden", "You can only duplicate templates you created");
  }
  const { _id, createdAt, updatedAt, publishedAt, assignments, status, createdBy, ...rest } = source as Record<string, unknown>;
  void [_id, createdAt, updatedAt, publishedAt, assignments, status, createdBy];
  const copy = await AssessmentTemplateModel.create({ ...rest, title: `${source.title} (copy)`.slice(0, 200), status: "draft", createdBy: me._id, assignments: [] });
  await audit(req, me, "template.create", `Template duplicated: ${source.title}`, { resource: { type: "template", id: copy._id.toString() } });
  res.status(201).json({ id: copy._id.toString() });
});

/** PUT /templates/:id/assignments/:classId { dueAt } */
teachingRoutes.put("/templates/:id/assignments/:classId", ...staff, async (req, res) => {
  const me = currentUser(req);
  const template = await AssessmentTemplateModel.findById(objectId(req.params.id, "template"));
  if (!template) throw new ApiError(404, "template_not_found", "Assessment template not found");
  if (template.status !== "published") throw new ApiError(409, "not_published", "Publish the template before assigning it");
  const classId = objectId(req.params.classId, "class");
  const classGroup = await ClassGroupModel.findOne({ _id: classId, archived: false, ...(isAdminLike(me) ? {} : { teachers: me._id }) });
  if (!classGroup) throw new ApiError(403, "forbidden", "You can only assign assessments to your own classes");
  const dueAt = req.body?.dueAt ? new Date(`${req.body.dueAt}T23:59:00`) : undefined;
  if (dueAt && Number.isNaN(dueAt.getTime())) throw new ApiError(400, "invalid_date", "That due date isn't valid");
  const existing = template.assignments.find((a) => a.classGroup.equals(classId));
  if (existing) existing.dueAt = dueAt;
  else template.assignments.push({ classGroup: classId, assignedAt: new Date(), dueAt });
  await template.save();
  await audit(req, me, "template.assign", `${template.title} assigned to ${classGroup.name}`, { resource: { type: "template", id: template._id.toString() } });
  res.json({ ok: true });
});

/** DELETE /templates/:id/assignments/:classId */
teachingRoutes.delete("/templates/:id/assignments/:classId", ...staff, async (req, res) => {
  const me = currentUser(req);
  const template = await AssessmentTemplateModel.findById(objectId(req.params.id, "template"));
  if (!template) throw new ApiError(404, "template_not_found", "Assessment template not found");
  const classId = objectId(req.params.classId, "class");
  if (!isAdminLike(me) && !(await ClassGroupModel.exists({ _id: classId, teachers: me._id }))) {
    throw new ApiError(403, "forbidden", "You can only change assignments for your own classes");
  }
  template.assignments = template.assignments.filter((a) => !a.classGroup.equals(classId)) as typeof template.assignments;
  await template.save();
  await audit(req, me, "template.unassign", `${template.title} unassigned from a class`, { resource: { type: "template", id: template._id.toString() } });
  res.json({ ok: true });
});

/** Teachers mark attempts from their own classes; admins can mark any. */
async function markingScope(me: UserDocument) {
  if (isAdminLike(me)) return {};
  const classes = await ClassGroupModel.find({ teachers: me._id }, { _id: 1 }).lean();
  return { classGroup: { $in: classes.map((c) => c._id) } };
}

/** GET /marking: submitted work waiting to be marked or released. */
teachingRoutes.get("/marking", ...staff, async (req, res) => {
  const me = currentUser(req);
  const attempts = await AssessmentAttemptModel.find({ ...(await markingScope(me)), status: { $in: ["submitted", "marked", "released"] } })
    .sort({ submittedAt: -1 })
    .limit(500)
    .lean();
  const people = await names(attempts.map((a) => a.student));
  const templates = new Map((await AssessmentTemplateModel.find({ _id: { $in: attempts.map((a) => a.template) } }, { title: 1 }).lean()).map((t) => [t._id.toString(), t.title]));
  const classes = new Map((await ClassGroupModel.find({ _id: { $in: attempts.flatMap((a) => (a.classGroup ? [a.classGroup] : [])) } }, { name: 1 }).lean()).map((c) => [c._id.toString(), c.name]));
  res.json({
    counts: {
      toMark: attempts.filter((a) => a.status === "submitted").length,
      toRelease: attempts.filter((a) => a.status === "marked").length,
      released: attempts.filter((a) => a.status === "released").length,
    },
    attempts: attempts.map((a) => ({
      id: a._id.toString(),
      student: people.get(a.student.toString()) ?? "Student",
      assessment: templates.get(a.template.toString()) ?? "Assessment",
      className: a.classGroup ? classes.get(a.classGroup.toString()) ?? "" : "",
      submitted: a.submittedAt ? formatTimestamp(a.submittedAt) : "",
      status: a.status,
      percent: a.result?.percent ?? null,
      grade: a.result?.grade ?? null,
      unmarked: a.responses.filter((r) => typeof r.pointsAwarded !== "number").length,
    })),
  });
});

/** POST /marking/release { ids }: issues coins and achievements; the ledger write happens in the background. */
teachingRoutes.post("/marking/release", ...staff, async (req, res) => {
  const me = currentUser(req);
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map((id: unknown) => objectId(id, "attempt"));
  if (ids.length === 0) throw new ApiError(400, "nothing_selected", "Choose at least one marked result to release");
  const attempts = await AssessmentAttemptModel.find({ _id: { $in: ids }, status: "marked", ...(await markingScope(me)) });
  let coins = 0;
  for (const attempt of attempts) {
    attempt.status = "released";
    attempt.releasedAt = new Date();
    await attempt.save();
    const rewards = await issueRewards(attempt, me._id);
    coins += rewards.coins;
    await audit(req, me, "results.release", `Result released (${attempt.result?.percent}%, ${rewards.coins} coins)`, {
      subjectStudent: attempt.student,
      resource: { type: "attempt", id: attempt._id.toString() },
      details: rewards.achievements.length ? { achievements: rewards.achievements } : {},
    });
  }
  if (attempts.length) syncLedgerSoon();
  res.json({ released: attempts.length, coins, skipped: ids.length - attempts.length });
});

async function markableAttempt(req: Request) {
  const me = currentUser(req);
  const attempt = await AssessmentAttemptModel.findOne({ _id: objectId(req.params.id, "attempt"), ...(await markingScope(me)) });
  if (!attempt) throw new ApiError(404, "attempt_not_found", "Submission not found (or not in your classes)");
  if (attempt.status === "in_progress") throw new ApiError(409, "not_submitted", "The student hasn't submitted this yet");
  return attempt;
}

/** GET /marking/:id */
teachingRoutes.get("/marking/:id", ...staff, async (req, res) => {
  const me = currentUser(req);
  const attempt = await markableAttempt(req);
  const student = await UserModel.findById(attempt.student, { firstName: 1, lastName: 1, walletId: 1 }).lean();
  const template = await AssessmentTemplateModel.findById(attempt.template, { title: 1, subject: 1 }).lean();
  const items = await AssessmentItemModel.find({ _id: { $in: attempt.questions.map((q) => q.item) } }).select("+answer").lean();
  const byId = new Map(items.map((i) => [i._id.toString(), i]));
  await audit(req, me, "marking.view", `${student?.firstName} ${student?.lastName}: ${template?.title}`, { subjectStudent: attempt.student });
  res.json({
    id: attempt._id.toString(),
    student: `${student?.firstName} ${student?.lastName}`,
    walletId: student?.walletId ?? "",
    assessment: template?.title ?? "Assessment",
    subject: template?.subject ?? "",
    status: attempt.status,
    submitted: attempt.submittedAt ? formatTimestamp(attempt.submittedAt) : "",
    feedback: attempt.result?.feedback ?? "",
    result: attempt.result ? { percent: attempt.result.percent, grade: attempt.result.grade, score: attempt.result.score, maxScore: attempt.result.maxScore, coins: attempt.result.coinsAwarded } : null,
    questions: attempt.questions.map((q, index) => {
      const item = byId.get(q.item.toString());
      const response = attempt.responses.find((r) => r.item.equals(q.item));
      return {
        number: index + 1,
        itemId: q.item.toString(),
        skill: skillLabel(q.skill as SkillKey),
        type: item?.type ?? "multiple_choice",
        prompt: item?.prompt ?? "",
        options: item?.options.map((o) => ({ key: o.key, text: o.text })) ?? [],
        correctOption: item?.answer?.correctOption ?? "",
        modelAnswer: item?.answer?.modelAnswer ?? "",
        rubric: item?.answer?.rubric ?? "",
        maxPoints: q.maxPoints,
        answer: response?.answer ?? "",
        points: typeof response?.pointsAwarded === "number" ? response.pointsAwarded : null,
      };
    }),
  });
});

/** AI marking help must be turned on by an admin, and AI must be set up. */
async function aiMarkingMode(): Promise<"claude" | "offline"> {
  const school = await currentSchool();
  if (!school?.aiMarkingEnabled) throw new ApiError(403, "ai_marking_off", "AI marking help is turned off. An administrator can turn it on in School Settings.");
  const mode = await aiMode();
  if (mode === "off") throw new ApiError(409, "ai_off", "AI isn't set up on this server. An administrator needs to add ANTHROPIC_API_KEY.");
  return mode;
}

// Rate limit per teacher, not per IP address: a whole school can share one.
const perUser = (req: Request) => String(currentUser(req)._id);

/** POST /marking/:id/ai-suggest: suggested marks for written answers. Never saved. */
teachingRoutes.post("/marking/:id/ai-suggest", ...staff, rateLimit("ai-mark", 60, 10 * 60_000, perUser), async (req, res) => {
  const me = currentUser(req);
  const mode = await aiMarkingMode();
  const attempt = await markableAttempt(req);
  if (attempt.status === "released") throw new ApiError(409, "already_released", "Results have been released, so marks are final");
  const items = await AssessmentItemModel.find({ _id: { $in: attempt.questions.map((q) => q.item) }, type: "short_response" }).select("+answer").lean();
  const inputs = attempt.questions
    .map((q) => {
      const item = items.find((i) => i._id.equals(q.item));
      if (!item) return null;
      return {
        itemId: q.item.toString(),
        skill: skillLabel(q.skill as SkillKey),
        prompt: item.prompt,
        modelAnswer: item.answer?.modelAnswer ?? "",
        rubric: item.answer?.rubric ?? "",
        maxPoints: q.maxPoints,
        answer: attempt.responses.find((r) => r.item.equals(q.item))?.answer ?? "",
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  if (!inputs.length) throw new ApiError(400, "nothing_to_mark", "There are no written answers on this paper.");
  let suggestions;
  try {
    suggestions = await suggestMarks(inputs, mode);
  } catch (error) {
    throw new ApiError(502, "ai_failed", describeAiError(error));
  }
  await audit(req, me, "ai.suggest_marks", `AI suggested marks for ${inputs.length} written answer${inputs.length === 1 ? "" : "s"}`, { subjectStudent: attempt.student, resource: { type: "attempt", id: attempt._id.toString() }, details: { mode } });
  res.json({ suggestions, ...aiStatus() });
});

/** POST /marking/:id/ai-feedback: a draft feedback comment. Never saved. */
teachingRoutes.post("/marking/:id/ai-feedback", ...staff, rateLimit("ai-feedback", 60, 10 * 60_000, perUser), async (req, res) => {
  const me = currentUser(req);
  const mode = await aiMarkingMode();
  const attempt = await markableAttempt(req);
  const template = await AssessmentTemplateModel.findById(attempt.template, { title: 1 }).lean();
  const items = await AssessmentItemModel.find({ _id: { $in: attempt.questions.map((q) => q.item) } }, { prompt: 1 }).lean();
  const result = attempt.result ?? computeResult(attempt); // provisional until fully marked
  let feedback;
  try {
    feedback = await draftFeedback(
      {
        assessment: template?.title ?? "Assessment",
        percent: result.percent,
        skills: result.skillScores.map((s) => ({ skill: skillLabel(s.skill as SkillKey), percent: s.percent })),
        questions: attempt.questions.map((q) => {
          const response = attempt.responses.find((r) => r.item.equals(q.item));
          return {
            skill: skillLabel(q.skill as SkillKey),
            prompt: items.find((i) => i._id.equals(q.item))?.prompt ?? "",
            answer: response?.answer ?? "",
            points: typeof response?.pointsAwarded === "number" ? response.pointsAwarded : null,
            maxPoints: q.maxPoints,
          };
        }),
      },
      mode,
    );
  } catch (error) {
    throw new ApiError(502, "ai_failed", describeAiError(error));
  }
  await audit(req, me, "ai.draft_feedback", "AI drafted feedback", { subjectStudent: attempt.student, resource: { type: "attempt", id: attempt._id.toString() }, details: { mode } });
  res.json({ feedback, ...aiStatus() });
});

/** POST /marking/:id { marks: { [itemId]: points }, feedback } */
teachingRoutes.post("/marking/:id", ...staff, async (req, res) => {
  const me = currentUser(req);
  const attempt = await markableAttempt(req);
  if (attempt.status === "released") throw new ApiError(409, "already_released", "Results have been released, so marks are final");
  const marks = (req.body?.marks ?? {}) as Record<string, unknown>;
  for (const question of attempt.questions) {
    const given = marks[question.item.toString()];
    if (given === undefined || given === null || given === "") continue;
    const points = Number(given);
    if (!Number.isFinite(points) || points < 0 || points > question.maxPoints) {
      throw new ApiError(400, "invalid_mark", `Marks for each question must be between 0 and its maximum (${question.maxPoints})`);
    }
    const response = attempt.responses.find((r) => r.item.equals(question.item));
    if (!response) attempt.responses.push({ item: question.item, pointsAwarded: points, correct: points === question.maxPoints });
    else {
      response.pointsAwarded = points;
      response.correct = points === question.maxPoints;
    }
  }
  const feedback = text(req.body?.feedback, "Feedback", { max: 5000 });
  const complete = attempt.questions.every((q) => typeof attempt.responses.find((r) => r.item.equals(q.item))?.pointsAwarded === "number");
  if (complete) {
    attempt.set("result", computeResult(attempt, feedback));
    attempt.status = "marked";
    attempt.markedAt = new Date();
    attempt.markedBy = me._id;
  }
  await attempt.save();
  await audit(req, me, "marking.save", complete ? "Marking completed" : "Marking saved", { subjectStudent: attempt.student, resource: { type: "attempt", id: attempt._id.toString() } });
  res.json({ status: attempt.status, result: attempt.result ?? null });
});
