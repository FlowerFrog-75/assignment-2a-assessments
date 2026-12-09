// The school's Blockchain check: one student's coins and results compared with
// the blockchain, and, on request, every student's.
import { Router } from "express";
import { AssessmentAttemptModel, AssessmentTemplateModel, SKILL_KEYS, UserModel, WalletEventModel, walletBalances, type SkillKey } from "../db";
import { computeEvidenceHash, describeLedgerError, getLedgerWallet, type LedgerWallet } from "../ledger";
import { requireAuth, requireRole } from "../auth/session";
import { auditSchoolLedger } from "../platform/ledger-audit";

export type ResultCheck = {
  attemptId: string;
  title: string;
  subject: string;
  percent: number;
  grade: string | null;
  status: "genuine" | "changed" | "waiting";
};

export type LedgerCheckData = {
  /** Coin records across the school not yet on the blockchain. */
  waiting: number;
  students: { walletId: string; name: string }[];
  walletId: string;
  studentName: string | null;
  reachable: boolean;
  message: string | null;
  /** This student's coin records not yet on the blockchain. */
  studentWaiting: number;
  skills: { key: SkillKey; onLedger: number; inSchool: number }[];
  results: ResultCheck[];
};

async function loadLedgerCheck(requestedWallet?: string): Promise<LedgerCheckData> {
  const studentDocs = await UserModel.find({ role: "student", walletId: { $type: "string" } }, { firstName: 1, lastName: 1, walletId: 1 }).sort({ lastName: 1 }).lean();
  const students = studentDocs.map((s) => ({ walletId: s.walletId!, name: `${s.firstName} ${s.lastName}` }));
  const latest = await WalletEventModel.findOne({}, { student: 1 }).sort({ createdAt: -1 }).lean();
  const latestWallet = latest ? studentDocs.find((s) => s._id.equals(latest.student))?.walletId : undefined;
  const walletId = (requestedWallet?.trim() || latestWallet || students[0]?.walletId || "").toUpperCase();
  const student = studentDocs.find((s) => s.walletId === walletId);
  const waiting = await WalletEventModel.countDocuments({ "ledger.status": { $ne: "committed" } });

  const data: LedgerCheckData = {
    waiting,
    students,
    walletId,
    studentName: student ? `${student.firstName} ${student.lastName}` : null,
    reachable: true,
    message: null,
    studentWaiting: 0,
    skills: [],
    results: [],
  };
  if (!student) return data;

  let ledger: LedgerWallet | null = null;
  try {
    ledger = await getLedgerWallet(walletId);
  } catch (error) {
    data.reachable = false;
    data.message = describeLedgerError(error);
  }

  const inSchool = new Map((await walletBalances(student._id)).map((b) => [b.skill, b.coins]));
  data.skills = SKILL_KEYS.map((key) => ({ key, onLedger: ledger?.balances[key] ?? 0, inSchool: inSchool.get(key) ?? 0 })).filter(
    (s) => s.onLedger || s.inSchool,
  );

  const events = await WalletEventModel.find({ student: student._id }, { type: 1, sourceAttempt: 1, ledger: 1 }).lean();
  data.studentWaiting = events.filter((e) => e.ledger?.status !== "committed").length;
  const recorded = new Map((ledger?.events ?? []).map((e) => [e.eventId, e.evidenceHash]));
  const attempts = await AssessmentAttemptModel.find({ student: student._id, status: "released" }).sort({ releasedAt: 1 });
  const templates = new Map(
    (await AssessmentTemplateModel.find({ _id: { $in: attempts.map((a) => a.template) } }, { title: 1, subject: 1 }).lean()).map((t) => [t._id.toString(), t]),
  );
  for (const attempt of attempts) {
    const hash = events
      .filter((e) => e.type === "issued" && e.sourceAttempt?.equals(attempt._id))
      .map((e) => recorded.get(e._id.toString()))
      .find(Boolean);
    const template = templates.get(attempt.template.toString());
    data.results.push({
      attemptId: attempt._id.toString(),
      title: template?.title ?? "Assessment",
      subject: template?.subject ?? "",
      percent: attempt.result?.percent ?? 0,
      grade: attempt.result?.grade ?? null,
      status: !hash ? "waiting" : hash === computeEvidenceHash(attempt, walletId) ? "genuine" : "changed",
    });
  }
  return data;
}

export const ledgerRoutes = Router();

/** GET /api/ledger/overview?wallet=: administrators only. */
ledgerRoutes.get("/ledger/overview", requireAuth(), requireRole("admin"), async (req, res) => {
  res.json(await loadLedgerCheck(typeof req.query.wallet === "string" ? req.query.wallet : undefined));
});

/** GET /api/ledger/check-all: every student with coins compared with the blockchain. */
ledgerRoutes.get("/ledger/check-all", requireAuth(), requireRole("admin"), async (_req, res) => {
  try {
    const audit = await auditSchoolLedger();
    res.json({
      reachable: true,
      checked: audit.wallets.length,
      problems: audit.problems,
      waiting: audit.pending,
      issues: audit.wallets.filter((w) => w.problems.length).map((w) => ({ name: w.name, walletId: w.walletId, problems: w.problems })),
    });
  } catch (error) {
    res.json({ reachable: false, message: describeLedgerError(error), checked: 0, problems: 0, waiting: 0, issues: [] });
  }
});
