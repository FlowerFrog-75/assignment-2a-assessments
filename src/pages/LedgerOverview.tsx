import { useState } from 'react';
import type { Page } from '../types';
import { useApiData } from '../lib/api';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, PageStatus, Select, skillLabel } from '../components/ui';

interface Props { setPage: (p: Page) => void; }

interface ResultCheck {
  attemptId: string;
  title: string;
  subject: string;
  percent: number;
  grade: string | null;
  status: 'genuine' | 'changed' | 'waiting';
}

interface LedgerCheck {
  waiting: number;
  students: { walletId: string; name: string }[];
  walletId: string;
  studentName: string | null;
  reachable: boolean;
  message: string | null;
  studentWaiting: number;
  skills: { key: string; onLedger: number; inSchool: number }[];
  results: ResultCheck[];
}

interface CheckAll {
  reachable: boolean;
  message?: string;
  checked: number;
  problems: number;
  waiting: number;
  issues: { name: string; walletId: string; problems: string[] }[];
}

// Design preview sample data, same shape as GET /api/ledger/overview and /api/ledger/check-all.
const sample: LedgerCheck = {
  waiting: 0,
  students: [{ walletId: 'DSW-2024-MC-0042', name: 'Mia Chen' }],
  walletId: 'DSW-2024-MC-0042',
  studentName: 'Mia Chen',
  reachable: true,
  message: null,
  studentWaiting: 0,
  skills: [
    { key: 'critical-thinking', onLedger: 120, inSchool: 120 },
    { key: 'research', onLedger: 60, inSchool: 60 },
  ],
  results: [{ attemptId: '1', title: 'Term 3 Check-in', subject: 'General Capabilities', percent: 82, grade: 'B', status: 'genuine' }],
};
const sampleAll: CheckAll = { reachable: true, checked: 24, problems: 0, waiting: 0, issues: [] };

const UNREACHABLE = "The blockchain can't be reached right now. Coins are kept and sent when it's back. If this lasts, contact Kanavoogle support.";

export default function LedgerOverview({ setPage }: Props) {
  const [wallet, setWallet] = useState<string | null>(null);
  const [checkAll, setCheckAll] = useState(0);
  const check = useApiData<LedgerCheck>(`/ledger/overview${wallet ? `?wallet=${encodeURIComponent(wallet)}` : ''}`, sample);
  const all = useApiData<CheckAll>(checkAll ? `/ledger/check-all?n=${checkAll}` : null, sampleAll);

  if (!check.ready) return <PageStatus error={check.error} onRetry={check.reload} />;
  const data = check.data;
  const showAll = checkAll > 0 || all.source === 'demo';

  return (
    <div className="p-6 max-w-5xl">
      <PageHeader
        eyebrow="Blockchain"
        accent="blue"
        title="Blockchain check"
        subtitle="Every coin a student earns is recorded on a blockchain that the school and Kanavoogle both keep. This page checks the school's records still match it."
        actions={<Button variant="secondary" accent="blue" busy={checkAll > 0 && !all.ready && !all.error} onClick={() => setCheckAll((n) => n + 1)}>Check every student</Button>}
      />

      {data.waiting > 0 && (
        <div className="mb-4">
          <Alert tone="amber">
            {data.waiting} coin record{data.waiting === 1 ? ' is' : 's are'} waiting to go on the blockchain. They're sent again every 5 minutes, or use “Retry blockchain sync” on{' '}
            <button type="button" className="underline font-semibold" onClick={() => setPage('admin-coins')}>Skill Coins</button>.
          </Alert>
        </div>
      )}

      {showAll && (
        <Card className="mb-6">
          {!all.ready ? (
            all.error ? <Alert>{all.error.message}</Alert> : <p className="text-sm text-gray-500 font-body">Checking every student…</p>
          ) : !all.data.reachable ? (
            <Alert>{UNREACHABLE}</Alert>
          ) : all.data.problems === 0 ? (
            <div className="font-body">
              <div className="font-display font-semibold text-emerald-800">✓ Every student matches the blockchain</div>
              <p className="text-sm text-emerald-700 mt-1">{all.data.checked} student{all.data.checked === 1 ? '' : 's'} with coins checked: coin totals and results agree.</p>
            </div>
          ) : (
            <div className="font-body">
              <div className="font-display font-semibold text-red-800">{all.data.problems} problem{all.data.problems === 1 ? '' : 's'} found</div>
              <p className="text-sm text-red-700 mt-1 mb-3">A result that no longer matches the blockchain was changed after its coins were recorded. Contact Kanavoogle support.</p>
              <ul className="text-sm text-gray-700 space-y-1">
                {all.data.issues.map((i) => (
                  <li key={i.walletId}><strong>{i.name}</strong>: {i.problems.join('; ')}</li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      {data.students.length === 0 ? (
        <EmptyState icon="⛓️" title="No students yet">Once students have results, their coins can be checked here.</EmptyState>
      ) : (
        <Card>
          <div className="flex items-center justify-between gap-4 mb-4">
            <h2 className="font-display font-semibold text-gray-900">{data.studentName ?? 'Student'}</h2>
            <label className="flex items-center gap-2 text-sm text-gray-500 font-body">
              Student
              <Select value={data.walletId} onChange={(e) => setWallet(e.target.value)}>
                {data.students.map((s) => (
                  <option key={s.walletId} value={s.walletId}>{s.name}</option>
                ))}
              </Select>
            </label>
          </div>

          {!data.reachable && <div className="mb-4"><Alert>{UNREACHABLE}</Alert></div>}

          <h3 className="text-sm font-semibold text-gray-700 font-body mb-2">Coins</h3>
          {data.skills.length === 0 ? (
            <p className="text-sm text-gray-500 font-body mb-5">Not assessed yet: no coins.</p>
          ) : (
            <table className="w-full text-sm font-body mb-5">
              <thead>
                <tr className="text-left text-xs text-gray-400 uppercase tracking-wider border-b border-[#E8EAF0]">
                  <th className="py-2 pr-3">Skill</th>
                  <th className="py-2 pr-3 text-right">School records</th>
                  <th className="py-2 pr-3 text-right">Blockchain</th>
                  <th className="py-2">Check</th>
                </tr>
              </thead>
              <tbody>
                {data.skills.map((s) => (
                  <tr key={s.key} className="border-b border-[#F3F4F8] last:border-0">
                    <td className="py-2 pr-3 text-gray-800">{skillLabel(s.key)}</td>
                    <td className="py-2 pr-3 text-right font-semibold">{s.inSchool}</td>
                    <td className="py-2 pr-3 text-right font-semibold">{data.reachable ? s.onLedger : '-'}</td>
                    <td className="py-2">
                      {!data.reachable ? <Badge>Not checked</Badge>
                        : s.onLedger === s.inSchool ? <Badge tone="green">✓ Matches</Badge>
                        : data.studentWaiting ? <Badge tone="amber">Waiting for the blockchain</Badge>
                        : <Badge tone="red">Doesn't match</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h3 className="text-sm font-semibold text-gray-700 font-body mb-1">Results</h3>
          <p className="text-xs text-gray-500 font-body mb-2">When coins are recorded, a fingerprint of the result goes with them. If anyone edits the result later, it stops matching.</p>
          {data.results.length === 0 ? (
            <p className="text-sm text-gray-500 font-body">No released results yet.</p>
          ) : (
            <table className="w-full text-sm font-body">
              <tbody>
                {data.results.map((r) => (
                  <tr key={r.attemptId} className={`border-b border-[#F3F4F8] last:border-0 ${r.status === 'changed' ? 'bg-red-50' : ''}`}>
                    <td className="py-2 pr-3">
                      <div className="font-semibold text-gray-800">{r.title}</div>
                      <div className="text-xs text-gray-400">{r.subject}</div>
                    </td>
                    <td className="py-2 pr-3 text-gray-700">{r.percent}%{r.grade ? ` · ${r.grade}` : ''}</td>
                    <td className="py-2 text-right">
                      {!data.reachable ? <Badge>Not checked</Badge>
                        : r.status === 'genuine' ? <Badge tone="green">✓ Unchanged</Badge>
                        : r.status === 'changed' ? <Badge tone="red">Changed after recording</Badge>
                        : <Badge tone="amber">Waiting for the blockchain</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  );
}
