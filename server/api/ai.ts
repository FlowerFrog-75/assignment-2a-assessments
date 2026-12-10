// Question-generation jobs run in the background; the screen polls a job to
// show its steps as they happen.
import { Router, type Request } from "express";
import { Types } from "mongoose";
import { SKILL_KEYS, skillLabel, type SkillKey } from "../db/constants";
import { AiJobModel, AssessmentItemModel, AssessmentTemplateModel, appendAuditLog, currentSchool, type UserDocument } from "../db/models";
import { currentUser, isAdminLike, requireAuth, requireRole } from "../auth/session";
import { blueprintAvailability } from "../assessment/engine";
import { generateItems, planTargets, type ItemRequest, type Target } from "../ai/item-agent";
import { aiMode, aiStatus, describeAiError } from "../ai/provider";
import { ApiError } from "./data";

export const aiRoutes = Router();
const staff = [requireAuth(), requireRole("teacher", "admin")];

const MAX_ITEMS = () => Math.max(1, Number(process.env.AI_MAX_ITEMS_PER_JOB ?? 10));
const DAILY_JOBS = () => Math.max(1, Number(process.env.AI_DAILY_JOBS ?? 20));
const STALE_AFTER_MS = 30 * 60_000;

type Actor = "author" | "validator" | "system";

async function addStep(jobId: Types.ObjectId, actor: Actor, text: string) {
  await AiJobModel.updateOne({ _id: jobId }, { $push: { steps: { actor, text: text.slice(0, 1_000), at: new Date() } } });
}

async function failJob(jobId: Types.ObjectId, message: string) {
  await addStep(jobId, "system", `Stopped: ${message}`);
  await AiJobModel.updateOne({ _id: jobId }, { $set: { status: "failed", error: message, finishedAt: new Date() } });
}

/** Jobs left running when the server stopped can never finish. Run at start-up and shutdown. */
export async function failInterruptedJobs(message = "The server restarted while this was running. Try again.") {
  const jobs = await AiJobModel.find({ status: { $in: ["queued", "running"] } }, { _id: 1 }).lean();
  for (const job of jobs) await failJob(job._id, message);
  return jobs.length;
}

function audit(req: Request, me: UserDocument, action: string, label: string, details: Record<string, unknown> = {}) {
  return appendAuditLog({ actor: me._id, actorRole: me.role, action, ip: req.ip, userAgent: req.get("user-agent"), status: "success", details: { label, ...details } });
}

/** GET /api/ai/status */
aiRoutes.get("/ai/status", ...staff, async (_req, res) => {
  const school = await currentSchool();
  res.json({ ...aiStatus(), markingEnabled: Boolean(school?.aiMarkingEnabled) });
});

async function startJob(req: Request, request: ItemRequest, label: string) {
  const me = currentUser(req);
  const status = await aiStatus();
  const mode = status.mode;
  if (mode === "off") throw new ApiError(409, "ai_off", "AI isn't set up on this server. An administrator needs to add ANTHROPIC_API_KEY.");
  const active = await AiJobModel.findOne({ requestedBy: me._id, status: { $in: ["queued", "running"] } }, { createdAt: 1 }).sort({ createdAt: -1 });
  if (active && Date.now() - active.createdAt.getTime() > STALE_AFTER_MS) {
    await failJob(active._id, "Timed out.");
  } else if (active) {
    throw new ApiError(409, "ai_busy", "You already have an AI job running.", { jobId: active._id.toString() });
  }
  const today = await AiJobModel.countDocuments({ requestedBy: me._id, createdAt: { $gt: new Date(Date.now() - 86_400_000) } });
  if (today >= DAILY_JOBS()) throw new ApiError(429, "ai_daily_limit", `You've reached today's limit of ${DAILY_JOBS()} AI jobs.`);
  const total = request.targets.reduce((t, x) => t + x.count, 0);
  if (total < 1) throw new ApiError(400, "nothing_to_do", "There are no questions to generate.");
  if (total > MAX_ITEMS()) throw new ApiError(400, "too_many", `Ask for at most ${MAX_ITEMS()} questions at a time.`);

  const job = await AiJobModel.create({ kind: "generate_items", status: "running", requestedBy: me._id, params: request, mode, model: status.model ?? undefined });
  await audit(req, me, "ai.generate", label, { job: job._id.toString(), mode });

  const log = (actor: Actor, text: string) => addStep(job._id, actor, text);
  generateItems({ request, requestedBy: me._id, log, mode })
    .then(async (result) => {
      const q = result.queued.length;
      const d = result.drafts.length;
      await log("system", `Done: ${q} question${q === 1 ? "" : "s"} waiting for your review${d ? `, ${d} kept as draft${d === 1 ? "" : "s"} (didn't pass review)` : ""}.`);
      await AiJobModel.updateOne(
        { _id: job._id },
        { $set: { status: "succeeded", queuedItems: result.queued, draftItems: result.drafts, usage: result.usage, model: result.model, finishedAt: new Date() } },
      );
    })
    .catch(async (error) => {
      const message = describeAiError(error);
      console.warn("[ai] job failed:", message);
      await failJob(job._id, message);
    })
    .catch((error: Error) => console.error("[ai] couldn't record the job's result:", error.message));
  return job;
}

/** POST /api/ai/item-jobs { subject, skills[], complexities[], count, types, yearLevel?, topic? } */
aiRoutes.post("/ai/item-jobs", ...staff, async (req, res) => {
  const body = req.body ?? {};
  const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 80) : "";
  if (!subject) throw new ApiError(400, "missing_field", "Subject is required");
  const skills = [...new Set((Array.isArray(body.skills) ? body.skills : []).filter((s: unknown): s is SkillKey => SKILL_KEYS.includes(s as SkillKey)))] as SkillKey[];
  if (!skills.length) throw new ApiError(400, "no_skills", "Choose at least one skill");
  const complexities = [...new Set((Array.isArray(body.complexities) ? body.complexities : []).map(Number).filter((c: number) => Number.isInteger(c) && c >= 1 && c <= 5))] as number[];
  if (!complexities.length) throw new ApiError(400, "no_complexity", "Choose at least one complexity level");
  const count = Number(body.count);
  if (!Number.isInteger(count) || count < 1) throw new ApiError(400, "invalid_count", "Choose how many questions to generate");
  const types = ["multiple_choice", "short_response", "mixed"].includes(body.types) ? body.types : "mixed";
  const yearLevel = Number(body.yearLevel) >= 1 && Number(body.yearLevel) <= 12 ? Number(body.yearLevel) : null;
  const topic = typeof body.topic === "string" && body.topic.trim() ? body.topic.trim().slice(0, 300) : null;
  const request: ItemRequest = { subject, targets: planTargets(skills, complexities, count), types, yearLevel, topic };
  const job = await startJob(req, request, `AI asked for ${count} question${count === 1 ? "" : "s"} (${subject})`);
  res.status(202).json({ jobId: job._id.toString() });
});

/** POST /api/ai/templates/:id/fill: generate exactly the questions a template's blueprint is missing. */
aiRoutes.post("/ai/templates/:id/fill", ...staff, async (req, res) => {
  const id = String(req.params.id);
  if (!Types.ObjectId.isValid(id)) throw new ApiError(400, "invalid_id", "That template ID isn't valid");
  const template = await AssessmentTemplateModel.findById(id);
  if (!template) throw new ApiError(404, "template_not_found", "Assessment template not found");
  const missing: Target[] = (await blueprintAvailability(template))
    .filter((row) => row.available < row.count)
    .map((row) => ({ skill: row.skill as SkillKey, complexity: row.complexity, count: row.count - row.available }));
  if (!missing.length) throw new ApiError(409, "nothing_missing", "This template already has enough approved questions.");
  const yearLevel = template.yearLevels ? Math.round((template.yearLevels.min + template.yearLevels.max) / 2) : null;
  const job = await startJob(req, { subject: template.subject, targets: missing, types: "mixed", yearLevel, topic: template.title }, `AI asked to fill missing questions for ${template.title}`);
  res.status(202).json({ jobId: job._id.toString(), missing: missing.map((m) => `${m.count} × ${skillLabel(m.skill)} (complexity ${m.complexity})`) });
});

async function jobView(job: InstanceType<typeof AiJobModel>) {
  const ids = [...job.queuedItems, ...job.draftItems];
  const items = await AssessmentItemModel.find({ _id: { $in: ids } }, { prompt: 1, skill: 1, complexity: 1, type: 1, status: 1, generation: 1 }).lean();
  return {
    id: job._id.toString(),
    status: job.status,
    mode: job.mode,
    model: job.model ?? null,
    params: job.params,
    steps: job.steps.map((s) => ({ at: s.at, actor: s.actor, text: s.text })),
    items: items.map((i) => ({
      id: i._id.toString(),
      prompt: i.prompt,
      skill: i.skill,
      skillLabel: skillLabel(i.skill as SkillKey),
      complexity: i.complexity,
      type: i.type,
      status: i.status,
      passed: Boolean(i.generation?.validation?.passed),
      notes: i.generation?.validation?.notes ?? "",
    })),
    usage: job.usage,
    error: job.error ?? null,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt ?? null,
  };
}

/** GET /api/ai/jobs/:id (the person who started it, or an admin) */
aiRoutes.get("/ai/jobs/:id", ...staff, async (req, res) => {
  const me = currentUser(req);
  const id = String(req.params.id);
  if (!Types.ObjectId.isValid(id)) throw new ApiError(400, "invalid_id", "That job ID isn't valid");
  const job = await AiJobModel.findOne({ _id: id, ...(isAdminLike(me) ? {} : { requestedBy: me._id }) });
  if (!job) throw new ApiError(404, "job_not_found", "AI job not found");
  res.json(await jobView(job));
});

/** GET /api/ai/jobs?limit=: your recent jobs, newest first. */
aiRoutes.get("/ai/jobs", ...staff, async (req, res) => {
  const me = currentUser(req);
  const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 20));
  const jobs = await AiJobModel.find({ requestedBy: me._id }).sort({ createdAt: -1 }).limit(limit);
  res.json({ jobs: await Promise.all(jobs.map(jobView)) });
});
