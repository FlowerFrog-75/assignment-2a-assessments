// Compares the current school's records with the blockchain: coin balances per skill,
// and each released result's fingerprint. Read-only.
import { SKILL_KEYS, skillLabel } from "../db/constants";
import { AssessmentAttemptModel, AssessmentTemplateModel, UserModel, WalletEventModel, walletBalances } from "../db/models";
import { computeEvidenceHash, getLedgerWallet } from "../ledger";
import type { LedgerOrg } from "../ledger/config";

export type WalletAudit = { name: string; walletId: string; coins: number; waiting: number; problems: string[] };
export type SchoolAudit = { wallets: WalletAudit[]; problems: number; pending: number };

/** `readAs` picks whose copy of the ledger to read: the school's or Kanavoogle's. */
export async function auditSchoolLedger(options: { walletId?: string; readAs?: LedgerOrg } = {}): Promise<SchoolAudit> {
  const readAs = options.readAs ?? "school";
  const students = await UserModel.find({ role: "student", walletId: options.walletId ?? { $type: "string" } }, { firstName: 1, lastName: 1, walletId: 1 }).sort({ lastName: 1 }).lean();
  if (options.walletId && students.length === 0) throw new Error(`No student with wallet ID ${options.walletId}`);
  const wallets: WalletAudit[] = [];
  let problems = 0;
  let pending = 0;

  for (const student of students) {
    const walletId = student.walletId!;
    const events = await WalletEventModel.find({ student: student._id }).lean();
    if (events.length === 0) continue;
    const ledger = await getLedgerWallet(walletId, readAs);
    const inDb = new Map((await walletBalances(student._id)).map((b) => [b.skill, b.coins]));
    const found: string[] = [];

    const waiting = events.filter((e) => e.ledger?.status !== "committed").length;
    pending += waiting;
    for (const skill of SKILL_KEYS) {
      const onLedger = ledger.balances[skill] ?? 0;
      const school = inDb.get(skill) ?? 0;
      if (onLedger !== school && !waiting) found.push(`${skillLabel(skill)}: ledger ${onLedger}, database ${school}`);
    }

    const recorded = new Map(ledger.events.map((e) => [e.eventId, e.evidenceHash]));
    const attempts = await AssessmentAttemptModel.find({ _id: { $in: events.flatMap((e) => (e.sourceAttempt ? [e.sourceAttempt] : [])) } });
    for (const attempt of attempts) {
      const eventIds = events.filter((e) => e.type === "issued" && e.sourceAttempt?.equals(attempt._id)).map((e) => e._id.toString());
      const hash = eventIds.map((id) => recorded.get(id)).find(Boolean);
      if (hash && hash !== computeEvidenceHash(attempt, walletId)) {
        const template = await AssessmentTemplateModel.findById(attempt.template, { title: 1 }).lean();
        found.push(`"${template?.title ?? attempt._id}" has changed since its coins were recorded`);
      }
    }
    problems += found.length;
    wallets.push({ name: `${student.firstName} ${student.lastName}`, walletId, coins: ledger.totalCoins, waiting, problems: found });
  }
  return { wallets, problems, pending };
}
